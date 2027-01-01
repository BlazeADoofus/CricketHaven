import { Client, REST, Routes, PermissionsBitField, ChannelType } from 'discord.js';
import express from 'express';
import { Chess } from 'chess.js';

// ============================================================
// EXPRESS
// ============================================================
const app = express();
app.get('/', (req, res) => res.send('CricketHaven V2 is Live!'));
app.listen(process.env.PORT || 10000);

// ============================================================
// CONSTANTS — set these in Render → Environment
// ============================================================
const TOKEN     = process.env.TOKEN;
const GROQ_KEY  = process.env.GROQ_KEY;
const CLIENT_ID = process.env.CLIENT_ID;
const PREFIX    = '-';

// ============================================================
// CLIENT
// Intents: GUILDS(1) | GUILD_MEMBERS(2) | GUILD_MESSAGES(512) | MESSAGE_CONTENT(32768)
// ============================================================
const client = new Client({ intents: [1, 2, 512, 32768] });
const rest   = new REST({ version: '10' }).setToken(TOKEN);

// ============================================================
// IN-MEMORY STORES (reset on restart — use a DB for persistence)
// ============================================================
const activeChessGames = new Map();
const economy          = new Map();   // userId -> account
const sessions         = new Map();   // gameId -> { type, ...state }
const villageGames     = new Map();   // guildId -> game state

// ============================================================
// SHARED HELPERS
// ============================================================
const V2    = 32768;
const EPH   = 64;
const V2EPH = V2 | EPH;

const COL = {
    blue:   1841069,
    red:    15548997,
    green:  3066993,
    orange: 15105570,
    red2:   15158332,
    gold:   15844367,
    purple: 10181046,
};

function container(accent, lines) {
    const arr = Array.isArray(lines) ? lines : [lines];
    return { type: 17, accent_color: accent, components: arr.map(l => typeof l === 'string' ? { type: 10, content: l } : l) };
}
function v2(accent, ...lines) { return { flags: V2, components: [container(accent, lines)] }; }
function v2Err(...lines) { return { flags: V2EPH, components: [container(COL.red, lines)] }; }
function row(...comps) { return { type: 1, components: comps }; }
function btn(label, style, customId, opts = {}) { return { type: 2, label, style, custom_id: customId, ...opts }; }

function fmt(n) { return Math.round(n).toLocaleString('en-US'); }
function genId() { return Math.random().toString(36).slice(2, 9); }
function isAdmin(member) { return member?.permissions.has(PermissionsBitField.Flags.ManageGuild); }

async function fetchMember(guild, userId) {
    return guild?.members.fetch(userId).catch(() => null) ?? null;
}

// ============================================================
// ECONOMY — CrickCoins
// ============================================================
const BANK_TIERS = {
    bronze:   { name: 'Bronze',   cap: 500,    cost: 0    },
    silver:   { name: 'Silver',   cap: 1500,   cost: 200  },
    gold:     { name: 'Gold',     cap: 5000,   cost: 600  },
    platinum: { name: 'Platinum', cap: 20000,  cost: 2000 },
};
const SHOP_ITEMS = {
    role:  { label: 'Custom Role',       cost: 100, emoji: '🎨' },
    robux: { label: '50 Robux',          cost: 350, emoji: '🪙' },
    exp:   { label: 'Server EXP (10k)',  cost: 500, emoji: '⭐' },
};

function getAccount(userId) {
    if (!economy.has(userId)) {
        economy.set(userId, {
            wallet: 50, bank: 0, bankTier: 'bronze',
            loan: 0, lastReward: 0, lastInterest: 0,
        });
    }
    return economy.get(userId);
}
function bankCap(acc) { return BANK_TIERS[acc.bankTier].cap; }
function netWorth(acc) { return acc.wallet + acc.bank; }

// ============================================================
// CARD / GAME UTILITIES
// ============================================================
const SUITS = ['♠️', '♥️', '♦️', '♣️'];
const RANKS = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
const RANK_ORDER = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];

function buildDeck() {
    const deck = [];
    for (const s of SUITS) for (const r of RANKS) deck.push({ rank: r, suit: s });
    return shuffle(deck);
}
function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}
function cardStr(c) { return `${c.rank}${c.suit}`; }
function handStr(cards) { return cards.map(cardStr).join(' '); }
function bjValue(c) { if (c.rank === 'A') return 11; if (['K','Q','J'].includes(c.rank)) return 10; return parseInt(c.rank); }
function bjTotal(cards) {
    let total = cards.reduce((s, c) => s + bjValue(c), 0);
    let aces = cards.filter(c => c.rank === 'A').length;
    while (total > 21 && aces > 0) { total -= 10; aces--; }
    return total;
}
function evaluatePoker(cards) {
    const ranks = cards.map(c => RANK_ORDER.indexOf(c.rank));
    const suits = cards.map(c => c.suit);
    const counts = {};
    ranks.forEach(r => counts[r] = (counts[r] || 0) + 1);
    const countVals = Object.values(counts).sort((a, b) => b - a);
    const isFlush = suits.every(s => s === suits[0]);
    const sorted  = [...ranks].sort((a, b) => a - b);
    const isWheel = JSON.stringify(sorted) === JSON.stringify([0, 1, 2, 3, 12]);
    const isStraight = isWheel || sorted.every((r, i) => i === 0 || r === sorted[i - 1] + 1);
    const isRoyal = isStraight && isFlush && !isWheel && sorted[0] === 8;

    if (isRoyal)                               return { name: 'Royal Flush',     mult: 100 };
    if (isStraight && isFlush)                 return { name: 'Straight Flush',  mult: 30  };
    if (countVals[0] === 4)                    return { name: 'Four of a Kind',  mult: 15  };
    if (countVals[0] === 3 && countVals[1] === 2) return { name: 'Full House',   mult: 6   };
    if (isFlush)                                return { name: 'Flush',          mult: 5   };
    if (isStraight)                             return { name: 'Straight',       mult: 4   };
    if (countVals[0] === 3)                     return { name: 'Three of a Kind',mult: 3   };
    if (countVals[0] === 2 && countVals[1] === 2) return { name: 'Two Pair',     mult: 2   };
    if (countVals[0] === 2) {
        const pairRank = parseInt(Object.keys(counts).find(k => counts[k] === 2));
        if (pairRank >= RANK_ORDER.indexOf('J')) return { name: 'Jacks or Better', mult: 1 };
    }
    return { name: 'No Win', mult: 0 };
}
function minesMultiplier(revealed, mines, total) {
    const safe = total - mines;
    let mult = 1;
    for (let i = 0; i < revealed; i++) mult *= (total - i) / (safe - i);
    return mult * 0.97;
}

// ============================================================
// GROQ AI — picks a working model automatically
// Optional: set GROQ_MODEL in Render to force a specific model.
// ============================================================
// GROQ-START
const GROQ_PREFERRED = ['llama-3.1-8b-instant', 'llama-3.3-70b-versatile', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b'];
const groqBadModels  = new Set();
let   groqModel      = process.env.GROQ_MODEL || null;

async function pickGroqModel() {
    const res  = await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${GROQ_KEY}` } });
    const data = await res.json().catch(() => ({}));
    const ids  = (data.data ?? [])
        .filter(m => m.active !== false)
        .map(m => m.id)
        .filter(id => !/whisper|tts|guard|playai|embed|orpheus|compound/i.test(id) && !groqBadModels.has(id));
    return GROQ_PREFERRED.find(id => ids.includes(id)) ?? ids[0] ?? null;
}

async function askGroq(prompt, retry = true) {
    groqModel ??= await pickGroqModel();
    if (!groqModel) return { ok: false, reason: 'No usable Groq model found for this API key.', model: 'none' };

    const model = groqModel;
    const res   = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${GROQ_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] }),
    });
    const data  = await res.json().catch(() => ({}));
    const reply = data?.choices?.[0]?.message?.content;
    if (res.ok && reply) return { ok: true, reply, model };

    // Model retired/renamed: blacklist it, re-detect, and retry once
    if (retry && (data?.error?.code === 'model_not_found' || res.status === 404)) {
        groqBadModels.add(model);
        groqModel = null;
        return askGroq(prompt, false);
    }
    return { ok: false, reason: data?.error?.message ?? `HTTP ${res.status}`, model };
}
// GROQ-END

// ============================================================
// SLASH COMMAND DEFINITIONS (unchanged: moderation / ask / ping / chess)
// ============================================================
const commands = [
    { name: 'ping',  description: 'V2 Ping' },
    { name: 'ask',   description: 'V2 AI',    options: [{ type: 3, name: 'prompt',   description: 'Query',  required: true }] },
    { name: 'chess', description: 'V2 Chess', options: [{ type: 6, name: 'opponent', description: 'Target', required: true }] },
    {
        name: 'mute', description: '🔇 Timeout a member',
        default_member_permissions: String(PermissionsBitField.Flags.ModerateMembers),
        options: [
            { type: 6, name: 'user',     description: 'Member to mute', required: true },
            { type: 4, name: 'duration', description: 'Duration in minutes (default 10, max 40320)', required: false },
            { type: 3, name: 'reason',   description: 'Reason for mute', required: false },
        ],
    },
    {
        name: 'unmute', description: '🔊 Remove a member\'s timeout',
        default_member_permissions: String(PermissionsBitField.Flags.ModerateMembers),
        options: [
            { type: 6, name: 'user',   description: 'Member to unmute', required: true },
            { type: 3, name: 'reason', description: 'Reason', required: false },
        ],
    },
    {
        name: 'kick', description: '👢 Kick a member from the server',
        default_member_permissions: String(PermissionsBitField.Flags.KickMembers),
        options: [
            { type: 6, name: 'user',   description: 'Member to kick', required: true },
            { type: 3, name: 'reason', description: 'Reason', required: false },
        ],
    },
    {
        name: 'ban', description: '🔨 Permanently ban a member',
        default_member_permissions: String(PermissionsBitField.Flags.BanMembers),
        options: [
            { type: 6, name: 'user',   description: 'Member to ban', required: true },
            { type: 3, name: 'reason', description: 'Reason', required: false },
        ],
    },
];

(async () => {
    try   { await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands }); }
    catch (e) { console.error('[Command Registration]', e); }
})();

// ============================================================
// SLASH / BUTTON / SELECT / MODAL INTERACTIONS
// ============================================================
client.on('interactionCreate', async (int) => {

    // ──────────────────────────────────────────────────────
    // /chess
    // ──────────────────────────────────────────────────────
    if (int.isChatInputCommand() && int.commandName === 'chess') {
        const opp  = int.options.getUser('opponent');
        const game = new Chess();
        activeChessGames.set(int.channelId, { white: int.user.id, black: opp.id, chess: game, strikes: 0 });
        const boardUrl = `https://lichess1.org/export/fen.gif?fen=${encodeURIComponent(game.fen())}`;
        return int.reply({
            flags: V2,
            components: [
                container(COL.blue, [
                    '### ♟️ CHESS BOARD', { type: 14, divider: true },
                    `⚪ **White:** <@${int.user.id}>\n⚫ **Black:** <@${opp.id}>\n\n➡️ **Turn for:** <@${int.user.id}>\n⚠️ **Illegal Moves:** 0/5`,
                    boardUrl,
                ]),
                row(btn('Play Move!', 1, 'chess_play'), btn('Resign', 4, 'chess_resign')),
            ],
        });
    }

    // ──────────────────────────────────────────────────────
    // /ping /ask
    // ──────────────────────────────────────────────────────
    if (int.isChatInputCommand() && int.commandName === 'ping') {
        return int.reply(v2(COL.blue, '### 📡 LATENCY', { type: 14, divider: true }, `Delay: \`${Date.now() - int.createdTimestamp}ms\``));
    }
    if (int.isChatInputCommand() && int.commandName === 'ask') {
        await int.deferReply();
        try {
            const out = await askGroq(int.options.getString('prompt'));
            if (!out.ok) {
                console.error('[ask] Groq error:', out.model, out.reason);
                return int.editReply(v2(COL.red, '### ❌ AI ERROR', { type: 14, divider: true },
                    `Groq rejected the request:\n\`${String(out.reason).substring(0, 250)}\`\nModel tried: \`${out.model}\``));
            }
            return int.editReply(v2(COL.blue, '### 👾 AI RESPONSE', { type: 14, divider: true }, out.reply.substring(0, 1000)));
        } catch (e) {
            console.error('[ask] Request failed:', e);
            return int.editReply(v2(COL.red, '### ❌ AI ERROR', { type: 14, divider: true }, 'Could not reach the AI service. Try again shortly.'));
        }
    }

    // ──────────────────────────────────────────────────────
    // MODERATION
    // ──────────────────────────────────────────────────────
    if (int.isChatInputCommand() && int.commandName === 'mute') {
        if (!int.guild) return int.reply(v2Err('### ❌ Server Only'));
        const target = int.options.getUser('user');
        const mins   = Math.min(Math.max(1, int.options.getInteger('duration') ?? 10), 40320);
        const reason = int.options.getString('reason') ?? 'No reason provided';
        const member = await fetchMember(int.guild, target.id);
        if (!member)             return int.reply(v2Err('### ❌ Member Not Found'));
        if (!member.moderatable) return int.reply(v2Err('### ❌ Cannot Moderate\nCheck my role is above theirs.'));
        await member.timeout(mins * 60_000, reason);
        return int.reply(v2(COL.orange, '### 🔇 MEMBER MUTED', { type: 14, divider: true },
            `**User:** <@${target.id}>\n**Duration:** ${mins} min(s)\n**Reason:** ${reason}\n**Mod:** <@${int.user.id}>`));
    }
    if (int.isChatInputCommand() && int.commandName === 'unmute') {
        if (!int.guild) return int.reply(v2Err('### ❌ Server Only'));
        const target = int.options.getUser('user');
        const reason = int.options.getString('reason') ?? 'No reason provided';
        const member = await fetchMember(int.guild, target.id);
        if (!member)             return int.reply(v2Err('### ❌ Member Not Found'));
        if (!member.moderatable) return int.reply(v2Err('### ❌ Cannot Moderate'));
        await member.timeout(null, reason);
        return int.reply(v2(COL.green, '### 🔊 MEMBER UNMUTED', { type: 14, divider: true },
            `**User:** <@${target.id}>\n**Reason:** ${reason}\n**Mod:** <@${int.user.id}>`));
    }
    if (int.isChatInputCommand() && int.commandName === 'kick') {
        if (!int.guild) return int.reply(v2Err('### ❌ Server Only'));
        const target = int.options.getUser('user');
        const reason = int.options.getString('reason') ?? 'No reason provided';
        const member = await fetchMember(int.guild, target.id);
        if (!member)          return int.reply(v2Err('### ❌ Member Not Found'));
        if (!member.kickable) return int.reply(v2Err('### ❌ Cannot Kick'));
        await member.kick(reason);
        return int.reply(v2(COL.orange, '### 👢 MEMBER KICKED', { type: 14, divider: true },
            `**User:** <@${target.id}> (${target.username})\n**Reason:** ${reason}\n**Mod:** <@${int.user.id}>`));
    }
    if (int.isChatInputCommand() && int.commandName === 'ban') {
        if (!int.guild) return int.reply(v2Err('### ❌ Server Only'));
        const target = int.options.getUser('user');
        const reason = int.options.getString('reason') ?? 'No reason provided';
        const member = await fetchMember(int.guild, target.id);
        if (!member)           return int.reply(v2Err('### ❌ Member Not Found'));
        if (!member.bannable)  return int.reply(v2Err('### ❌ Cannot Ban'));
        await member.ban({ reason });
        return int.reply(v2(COL.red2, '### 🔨 MEMBER BANNED', { type: 14, divider: true },
            `**User:** <@${target.id}> (${target.username})\n**Reason:** ${reason}\n**Mod:** <@${int.user.id}>`));
    }

    // ──────────────────────────────────────────────────────
    // MODAL SUBMIT — Custom Role purchase
    // ──────────────────────────────────────────────────────
    if (int.isModalSubmit() && int.customId.startsWith('rolemodal:')) {
        const cost = SHOP_ITEMS.role.cost;
        const acc  = getAccount(int.user.id);
        if (acc.wallet < cost) return int.reply(v2Err(`### ❌ Not Enough Coins\nYou need 🪙 ${fmt(cost)} CrickCoins.`));

        const name  = int.fields.getTextInputValue('role_name').slice(0, 90) || `${int.user.username}'s Role`;
        let   color = int.fields.getTextInputValue('role_color')?.replace('#', '') || '';
        if (!/^[0-9a-fA-F]{6}$/.test(color)) color = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0');

        try {
            const newRole = await int.guild.roles.create({ name, color: parseInt(color, 16) });
            await int.member.roles.add(newRole);
            acc.wallet -= cost;
            return int.reply(v2(COL.gold, '### 🎨 ROLE CREATED', { type: 14, divider: true },
                `Created and assigned **${name}** (#${color})!\n**-${fmt(cost)} CrickCoins** · Balance: 🪙 ${fmt(acc.wallet)}`));
        } catch {
            return int.reply(v2Err('### ❌ Failed\nI need **Manage Roles** permission (and my role above where the new role would sit).'));
        }
    }

    // ──────────────────────────────────────────────────────
    // STRING SELECT — Village vote
    // ──────────────────────────────────────────────────────
    if (int.isStringSelectMenu() && int.customId.startsWith('village:vote:')) {
        const guildId = int.customId.split(':')[2];
        const game = villageGames.get(guildId);
        if (!game || game.phase !== 'day') return int.reply({ flags: V2EPH, components: [container(COL.red, '### ❌ Voting is closed.')] });
        const voter = game.players.get(int.user.id);
        if (!voter?.alive) return int.reply({ flags: V2EPH, components: [container(COL.red, '### ❌ Only living players may vote.')] });
        game.dayVotes.set(int.user.id, int.values[0]);
        return int.reply({ flags: V2EPH, components: [container(COL.purple, `### ✅ Vote locked: <@${int.values[0]}>`)] });
    }

    // ──────────────────────────────────────────────────────
    // BUTTONS
    // ──────────────────────────────────────────────────────
    if (int.isButton()) {
        const cid = int.customId;

        // ── Shop ──
        if (cid.startsWith('shop:buy:')) {
            const key  = cid.split(':')[2];
            const item = SHOP_ITEMS[key];
            const acc  = getAccount(int.user.id);
            if (acc.wallet < item.cost) return int.reply(v2Err(`### ❌ Not Enough Coins\nYou need 🪙 ${fmt(item.cost)} CrickCoins for **${item.label}**.`));

            if (key === 'role') {
                return int.showModal({
                    title: 'Design Your Custom Role',
                    custom_id: `rolemodal:${genId()}`,
                    components: [
                        row({ type: 4, custom_id: 'role_name',  style: 1, label: 'Role Name',              required: true,  max_length: 90 }),
                        row({ type: 4, custom_id: 'role_color', style: 1, label: 'Hex Color (e.g. ff0066)', required: false, max_length: 7  }),
                    ],
                });
            }

            acc.wallet -= item.cost;
            return int.reply(v2(COL.gold, `### ${item.emoji} ${item.label.toUpperCase()} REDEEMED`, { type: 14, divider: true },
                `**-${fmt(item.cost)} CrickCoins** · Balance: 🪙 ${fmt(acc.wallet)}\n\n📋 **Redemption logged** — a staff member needs to manually deliver this prize to <@${int.user.id}>.`));
        }

        // ── Bank plan upgrade ──
        if (cid.startsWith('bankplan:')) {
            const tierKey = cid.split(':')[1];
            const tier    = BANK_TIERS[tierKey];
            const acc     = getAccount(int.user.id);
            if (acc.wallet < tier.cost) return int.reply(v2Err(`### ❌ Not Enough Coins\nNeed 🪙 ${fmt(tier.cost)} for the ${tier.name} plan.`));
            acc.wallet -= tier.cost;
            acc.bankTier = tierKey;
            return int.reply(v2(COL.green, `### 🏦 BANK UPGRADED → ${tier.name.toUpperCase()}`, { type: 14, divider: true },
                `New capacity: 🪙 ${fmt(tier.cap)}\nBalance: 🪙 ${fmt(acc.wallet)}`));
        }

        // ── Mines ──
        if (cid.startsWith('mines:')) return handleMinesButton(int, cid);

        // ── Blackjack ──
        if (cid.startsWith('bj:')) return handleBlackjackButton(int, cid);

        // ── Poker ──
        if (cid.startsWith('poker:')) return handlePokerButton(int, cid);

        // ── Crash ──
        if (cid.startsWith('crash:')) return handleCrashButton(int, cid);

        // ── HighLow ──
        if (cid.startsWith('hl:')) return handleHighLowButton(int, cid);

        // ── Village ──
        if (cid.startsWith('village:')) return handleVillageButton(int, cid);

        // ── Chess (unchanged) ──
        const data = activeChessGames.get(int.channelId);
        if (!data) return;
        if (cid === 'chess_resign') {
            activeChessGames.delete(int.channelId);
            return int.update(v2(COL.red, `### 🏳️ RESIGNED\n<@${int.user.id}> gave up.`));
        }
        if (cid === 'chess_play') {
            const turnId = data.chess.turn() === 'w' ? data.white : data.black;
            if (int.user.id !== turnId) return int.reply({ content: 'Not your turn!', ephemeral: true });
            await int.reply({ content: 'Send your move (e.g. e4, Nf3)!', ephemeral: true });
            const collector = int.channel.createMessageCollector({ filter: m => m.author.id === turnId, time: 30000, max: 1 });
            collector.on('collect', async m => {
                try {
                    data.chess.move(m.content);
                    if (m.deletable) m.delete().catch(() => {});
                    const isCheckmate = data.chess.isCheckmate();
                    const nextTurn    = data.chess.turn() === 'w' ? data.white : data.black;
                    const boardUrl    = `https://lichess1.org/export/fen.gif?fen=${encodeURIComponent(data.chess.fen())}`;
                    if (isCheckmate) activeChessGames.delete(int.channelId);
                    await int.message.edit({
                        flags: V2,
                        components: [
                            container(COL.blue, [
                                isCheckmate ? '### 🏆 CHECKMATE' : '### ♟️ CHESS BOARD', { type: 14, divider: true },
                                `⚪ **White:** <@${data.white}>\n⚫ **Black:** <@${data.black}>\n\n➡️ **Turn for:** <@${nextTurn}>\n⚠️ **Illegal Moves:** ${data.strikes}/5`,
                                boardUrl,
                            ]),
                            row(btn('Play Move!', 1, 'chess_play', { disabled: isCheckmate }), btn('Resign', 4, 'chess_resign', { disabled: isCheckmate })),
                        ],
                    });
                } catch {
                    data.strikes++;
                    if (data.strikes >= 5) {
                        activeChessGames.delete(int.channelId);
                        return int.message.edit(v2(COL.red, '🚨 **DQ: Too many illegal moves.**'));
                    }
                    await int.followUp({ content: `❌ Illegal Move! (${data.strikes}/5)`, ephemeral: true });
                }
            });
        }
    }
});

// ============================================================
// GAME HANDLERS — MINES
// ============================================================
function buildMinesGrid(game) {
    const rows = [];
    for (let r = 0; r < 4; r++) {
        const cols = [];
        for (let c = 0; c < 4; c++) {
            const idx = r * 4 + c;
            const revealed = game.revealed.includes(idx);
            cols.push(btn(revealed ? '💎' : '❔', revealed ? 3 : 2, `mines:${game.id}:${idx}`, { disabled: revealed || game.ended }));
        }
        rows.push(row(...cols));
    }
    rows.push(row(btn(`💰 Cash Out (${minesMultiplier(game.revealed.length, game.mines, 16).toFixed(2)}x)`, 3, `mines:${game.id}:cashout`, { disabled: game.ended || game.revealed.length === 0 })));
    return rows;
}
async function handleMinesButton(int, cid) {
    const [, id, action] = cid.split(':');
    const game = sessions.get(id);
    if (!game || game.type !== 'mines' || game.userId !== int.user.id) return int.reply({ content: 'This isn\'t your game.', ephemeral: true });
    if (game.ended) return int.deferUpdate();

    if (action === 'cashout') {
        const mult = minesMultiplier(game.revealed.length, game.mines, 16);
        const payout = Math.floor(game.bet * mult);
        game.ended = true;
        getAccount(int.user.id).wallet += payout;
        return int.update({
            flags: V2,
            components: [container(COL.green, [`### 💰 CASHED OUT`, { type: 14, divider: true }, `Multiplier: **${mult.toFixed(2)}x**\nPayout: 🪙 **${fmt(payout)}** CrickCoins`]), ...buildMinesGrid(game)],
        });
    }

    const idx = parseInt(action);
    if (game.minePositions.includes(idx)) {
        game.ended = true;
        game.revealed.push(idx);
        sessions.delete(id);
        return int.update({
            flags: V2,
            components: [container(COL.red, [`### 💥 BOOM!`, { type: 14, divider: true }, `You hit a mine and lost 🪙 **${fmt(game.bet)}** CrickCoins.`]), ...buildMinesGrid(game)],
        });
    }
    game.revealed.push(idx);
    const mult = minesMultiplier(game.revealed.length, game.mines, 16);
    return int.update({
        flags: V2,
        components: [container(COL.gold, [`### 💣 MINES — ${game.revealed.length}/${16 - game.mines} safe tiles found`, { type: 14, divider: true }, `Current multiplier: **${mult.toFixed(2)}x** · Potential: 🪙 ${fmt(Math.floor(game.bet * mult))}`]), ...buildMinesGrid(game)],
    });
}

// ============================================================
// GAME HANDLERS — BLACKJACK
// ============================================================
function bjRows(id, canDouble) {
    return [row(
        btn('🃏 Hit', 1, `bj:${id}:hit`),
        btn('✋ Stand', 2, `bj:${id}:stand`),
        btn('⏫ Double', 4, `bj:${id}:double`, { disabled: !canDouble }),
    )];
}
async function handleBlackjackButton(int, cid) {
    const [, id, action] = cid.split(':');
    const game = sessions.get(id);
    if (!game || game.type !== 'blackjack' || game.userId !== int.user.id) return int.reply({ content: 'This isn\'t your game.', ephemeral: true });
    if (game.ended) return int.deferUpdate();

    if (action === 'double') {
        const acc = getAccount(int.user.id);
        if (acc.wallet < game.bet) return int.reply({ content: 'Not enough coins to double!', ephemeral: true });
        acc.wallet -= game.bet;
        game.bet *= 2;
        game.player.push(game.deck.pop());
        return finishBlackjack(int, game, true);
    }
    if (action === 'hit') {
        game.player.push(game.deck.pop());
        if (bjTotal(game.player) > 21) return finishBlackjack(int, game, false);
        return int.update({
            flags: V2,
            components: [container(COL.blue, [`### 🃏 BLACKJACK`, { type: 14, divider: true }, `**You:** ${handStr(game.player)} (${bjTotal(game.player)})\n**Dealer:** ${cardStr(game.dealer[0])} 🂠`]), ...bjRows(id, false)],
        });
    }
    if (action === 'stand') return finishBlackjack(int, game, false, true);
}
function finishBlackjack(int, game) {
    let playerTotal = bjTotal(game.player);
    let resultText, color, payout = 0;

    if (playerTotal > 21) {
        resultText = `💥 **BUST!** You lost 🪙 ${fmt(game.bet)} CrickCoins.`;
        color = COL.red;
    } else {
        while (bjTotal(game.dealer) < 17) game.dealer.push(game.deck.pop());
        const dealerTotal = bjTotal(game.dealer);
        const playerBJ = game.player.length === 2 && playerTotal === 21;

        if (dealerTotal > 21 || playerTotal > dealerTotal) {
            payout = playerBJ ? Math.floor(game.bet * 2.5) : game.bet * 2;
            resultText = `🎉 **YOU WIN!** ${playerBJ ? '(Blackjack!) ' : ''}Payout: 🪙 **${fmt(payout)}**`;
            color = COL.green;
        } else if (playerTotal === dealerTotal) {
            payout = game.bet;
            resultText = `🤝 **PUSH** — bet returned (🪙 ${fmt(payout)})`;
            color = COL.blue;
        } else {
            resultText = `😔 **DEALER WINS.** You lost 🪙 ${fmt(game.bet)} CrickCoins.`;
            color = COL.red;
        }
        if (payout) getAccount(int.user.id).wallet += payout;
    }

    game.ended = true;
    sessions.delete(game.id);
    return int.update({
        flags: V2,
        components: [container(color, [
            '### 🃏 BLACKJACK — RESULT', { type: 14, divider: true },
            `**You:** ${handStr(game.player)} (${bjTotal(game.player)})\n**Dealer:** ${handStr(game.dealer)} (${bjTotal(game.dealer)})`,
            resultText,
        ])],
    });
}

// ============================================================
// GAME HANDLERS — POKER (video poker, Jacks or Better)
// ============================================================
function pokerRows(game) {
    const holdRow = row(...game.hand.map((c, i) => btn(`${cardStr(c)}${game.held[i] ? ' 🔒' : ''}`, game.held[i] ? 3 : 2, `poker:${game.id}:hold:${i}`, { disabled: game.drawn })));
    const drawRow = row(btn(game.drawn ? '✅ Drawn' : '🎴 Draw', 1, `poker:${game.id}:draw`, { disabled: game.drawn }));
    return [holdRow, drawRow];
}
async function handlePokerButton(int, cid) {
    const [, id, action, idx] = cid.split(':');
    const game = sessions.get(id);
    if (!game || game.type !== 'poker' || game.userId !== int.user.id) return int.reply({ content: 'This isn\'t your game.', ephemeral: true });
    if (game.drawn) return int.deferUpdate();

    if (action === 'hold') {
        game.held[parseInt(idx)] = !game.held[parseInt(idx)];
        return int.update({ flags: V2, components: [container(COL.purple, [`### 🂡 VIDEO POKER`, { type: 14, divider: true }, `Hand: ${handStr(game.hand)}\nToggle cards to **hold**, then **Draw**.`]), ...pokerRows(game)] });
    }
    if (action === 'draw') {
        game.hand = game.hand.map((c, i) => game.held[i] ? c : game.deck.pop());
        game.drawn = true;
        const result = evaluatePoker(game.hand);
        const payout = result.mult * game.bet;
        if (payout) getAccount(int.user.id).wallet += payout;
        sessions.delete(id);
        return int.update({
            flags: V2,
            components: [container(payout ? COL.green : COL.red, [
                '### 🂡 VIDEO POKER — RESULT', { type: 14, divider: true },
                `Final hand: ${handStr(game.hand)}\n**${result.name}**` + (payout ? ` — Payout: 🪙 **${fmt(payout)}**` : ` — You lost 🪙 ${fmt(game.bet)} CrickCoins.`),
            ])],
        });
    }
}

// ============================================================
// GAME HANDLERS — CRASH
// ============================================================
async function handleCrashButton(int, cid) {
    const [, id] = cid.split(':');
    const game = sessions.get(id);
    if (!game || game.type !== 'crash' || game.userId !== int.user.id) return int.reply({ content: 'This isn\'t your game.', ephemeral: true });
    if (game.ended) return int.deferUpdate();

    game.ended = true;
    clearInterval(game.interval);
    const payout = Math.floor(game.bet * game.multiplier);
    getAccount(int.user.id).wallet += payout;
    sessions.delete(id);
    return int.update({
        flags: V2,
        components: [container(COL.green, [`### 🚀 CASHED OUT @ ${game.multiplier.toFixed(2)}x`, { type: 14, divider: true }, `Payout: 🪙 **${fmt(payout)}** CrickCoins`])],
    });
}

// ============================================================
// GAME HANDLERS — HIGH / LOW
// ============================================================
function hlRows(id, canCashOut) {
    return [row(
        btn('⬆️ Higher', 1, `hl:${id}:higher`),
        btn('⬇️ Lower', 1, `hl:${id}:lower`),
        btn('💰 Cash Out', 3, `hl:${id}:cashout`, { disabled: !canCashOut }),
    )];
}
async function handleHighLowButton(int, cid) {
    const [, id, action] = cid.split(':');
    const game = sessions.get(id);
    if (!game || game.type !== 'highlow' || game.userId !== int.user.id) return int.reply({ content: 'This isn\'t your game.', ephemeral: true });
    if (game.ended) return int.deferUpdate();

    if (action === 'cashout') {
        game.ended = true;
        const payout = Math.floor(game.bet * game.multiplier);
        getAccount(int.user.id).wallet += payout;
        sessions.delete(id);
        return int.update({ flags: V2, components: [container(COL.green, [`### 💰 CASHED OUT @ ${game.multiplier.toFixed(2)}x`, { type: 14, divider: true }, `Current: ${cardStr(game.current)}\nPayout: 🪙 **${fmt(payout)}**`])] });
    }

    const next = game.deck.pop();
    const curIdx  = RANK_ORDER.indexOf(game.current.rank);
    const nextIdx = RANK_ORDER.indexOf(next.rank);
    let correct;
    if (nextIdx === curIdx) { game.current = next; return int.update({ flags: V2, components: [container(COL.blue, [`### 🔀 TIE — Push, guess again`, { type: 14, divider: true }, `Current: ${cardStr(next)}`]), ...hlRows(id, game.multiplier > 1)] }); }
    correct = action === 'higher' ? nextIdx > curIdx : nextIdx < curIdx;

    if (!correct) {
        game.ended = true;
        sessions.delete(id);
        return int.update({ flags: V2, components: [container(COL.red, [`### ❌ WRONG!`, { type: 14, divider: true }, `${cardStr(game.current)} → ${cardStr(next)}\nYou lost 🪙 ${fmt(game.bet)} CrickCoins.`])] });
    }

    game.current = next;
    game.multiplier *= 1.9;
    return int.update({
        flags: V2,
        components: [container(COL.gold, [`### ✅ CORRECT!`, { type: 14, divider: true }, `Current: ${cardStr(next)}\nMultiplier: **${game.multiplier.toFixed(2)}x** · Potential: 🪙 ${fmt(Math.floor(game.bet * game.multiplier))}`]), ...hlRows(id, true)],
    });
}

// ============================================================
// VILLAGE GAME (Among Us / Mafia style social deduction)
// ============================================================
const VILLAGE_ROLES = { MURDERER: 'Murderer', TRAITOR: 'Traitor', DETECTIVE: 'Detective', DOCTOR: 'Doctor', JOKER: 'Joker', VILLAGER: 'Villager' };
const EVIL_ROLES = [VILLAGE_ROLES.MURDERER, VILLAGE_ROLES.TRAITOR];

function lobbyEmbed(game) {
    const names = [...game.players.values()].map(p => `• ${p.username}`).join('\n') || '*nobody yet*';
    return {
        flags: V2,
        components: [
            container(COL.purple, [`## 🏘️ VILLAGE — Lobby`, { type: 14, divider: true }, `Host: <@${game.host}>\nPlayers (${game.players.size}):\n${names}\n\nNeed **4+** players. Press **Join**!`]),
            row(btn('🙋 Join', 1, `village:join:${game.guildId}`), btn('▶️ Start', 3, `village:begin:${game.guildId}`)),
        ],
    };
}
async function handleVillageButton(int, cid) {
    const parts = cid.split(':');
    const action = parts[1];
    const guildId = parts[2];
    const game = villageGames.get(guildId);
    if (!game) return int.reply({ content: 'No active Village game.', ephemeral: true });

    if (action === 'join') {
        if (game.phase !== 'lobby') return int.reply({ content: 'Game already started.', ephemeral: true });
        if (game.players.has(int.user.id)) return int.deferUpdate();
        game.players.set(int.user.id, { username: int.user.username, role: null, alive: true });
        return int.update(lobbyEmbed(game));
    }

    if (action === 'begin') {
        if (int.user.id !== game.host) return int.reply({ content: 'Only the host can start.', ephemeral: true });
        if (game.players.size < 4) return int.reply({ content: 'Need at least 4 players.', ephemeral: true });
        await int.update({ flags: V2, components: [container(COL.purple, '## 🏘️ VILLAGE\nAssigning roles and building channels...')] });
        return startVillageGame(int.guild, game);
    }

    if (action === 'act') { // village:act:guildId:ROLE:targetId  (sent via DM buttons)
        const role = parts[3], targetId = parts[4];
        if (role === 'MURDER') game.night.murder = targetId;
        if (role === 'PROTECT') game.night.protect = targetId;
        if (role === 'INVESTIGATE') {
            const target = game.players.get(targetId);
            const result = EVIL_ROLES.includes(target.role) ? '🔴 Suspicious (Evil)' : '🟢 Clean (Not Evil)';
            return int.update({ flags: V2, components: [container(COL.purple, `Investigation locked: <@${targetId}> → **${result}**`)] });
        }
        return int.update({ flags: V2, components: [container(COL.green, `✅ Action locked: <@${targetId}>`)] });
    }
}

async function startVillageGame(guild, game) {
    const ids = [...game.players.keys()];
    shuffle(ids);
    const roles = [VILLAGE_ROLES.MURDERER, VILLAGE_ROLES.DOCTOR, VILLAGE_ROLES.DETECTIVE];
    if (ids.length >= 6) roles.push(VILLAGE_ROLES.TRAITOR);
    if (ids.length >= 8) roles.push(VILLAGE_ROLES.JOKER);
    while (roles.length < ids.length) roles.push(VILLAGE_ROLES.VILLAGER);
    ids.forEach((id, i) => game.players.get(id).role = roles[i]);

    const overwrites = [
        { id: guild.roles.everyone.id, deny: [PermissionsBitField.Flags.ViewChannel] },
        { id: client.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ManageChannels] },
        ...ids.map(id => ({ id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] })),
    ];
    const gameChannel = await guild.channels.create({ name: '🏘️-village', type: ChannelType.GuildText, permissionOverwrites: overwrites });
    const graveChannel = await guild.channels.create({ name: '💀-graveyard', type: ChannelType.GuildText, permissionOverwrites: [{ id: guild.roles.everyone.id, deny: [PermissionsBitField.Flags.ViewChannel] }, { id: client.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] }] });
    game.channelId = gameChannel.id;
    game.graveId   = graveChannel.id;
    game.round     = 1;

    for (const id of ids) {
        const p = game.players.get(id);
        try {
            const user = await client.users.fetch(id);
            const evilMates = EVIL_ROLES.includes(p.role) ? ids.filter(x => x !== id && EVIL_ROLES.includes(game.players.get(x).role)).map(x => `<@${x}>`).join(', ') : '';
            await user.send(v2(COL.purple, `## 🎭 Your Role: ${p.role}`, { type: 14, divider: true },
                `Alignment: **${EVIL_ROLES.includes(p.role) ? 'Evil' : p.role === VILLAGE_ROLES.JOKER ? 'Neutral' : 'Village'}**` +
                (evilMates ? `\nFellow Evil: ${evilMates}` : '') +
                (p.role === VILLAGE_ROLES.JOKER ? '\nWin condition: get voted out by the town!' : '')));
        } catch { /* DMs closed — role still applies */ }
    }

    await gameChannel.send(v2(COL.purple, '## 🏘️ VILLAGE HAS BEGUN', { type: 14, divider: true },
        `${ids.length} players. Check your DMs for your role!\nNight ${game.round} is beginning...`));
    runVillageNight(guild, game);
}

async function runVillageNight(guild, game) {
    game.phase = 'night';
    game.night = { murder: null, protect: null };
    const alive = [...game.players.entries()].filter(([, p]) => p.alive);

    for (const [id, p] of alive) {
        let actionRole = null;
        if (p.role === VILLAGE_ROLES.MURDERER) actionRole = 'MURDER';
        if (p.role === VILLAGE_ROLES.DOCTOR)   actionRole = 'PROTECT';
        if (p.role === VILLAGE_ROLES.DETECTIVE) actionRole = 'INVESTIGATE';
        if (!actionRole) continue;
        try {
            const user = await client.users.fetch(id);
            const targets = alive.filter(([tid]) => tid !== id || actionRole === 'PROTECT').slice(0, 20);
            await user.send({
                flags: V2,
                components: [
                    container(COL.purple, `🌙 Night ${game.round}: choose your **${actionRole}** target.`),
                    row(...targets.slice(0, 5).map(([tid, tp]) => btn(tp.username, 2, `village:act:${game.guildId}:${actionRole}:${tid}`))),
                ],
            });
        } catch { /* ignore DM failure */ }
    }

    setTimeout(() => resolveVillageNight(guild, game), 45000);
}

async function resolveVillageNight(guild, game) {
    const channel = await guild.channels.fetch(game.channelId).catch(() => null);
    if (!channel) return;
    let deathText = '🌅 Nobody died last night!';
    if (game.night.murder && game.night.murder !== game.night.protect) {
        const victim = game.players.get(game.night.murder);
        if (victim) {
            victim.alive = false;
            deathText = `🔪 **${victim.username}** was murdered! (was **${victim.role}**)`;
            const grave = await guild.channels.fetch(game.graveId).catch(() => null);
            if (grave) grave.permissionOverwrites.create(game.night.murder, { ViewChannel: true, SendMessages: true }).catch(() => {});
        }
    }
    await channel.send(v2(COL.purple, `## 🌅 Day ${game.round}`, { type: 14, divider: true }, deathText));

    if (checkVillageWin(guild, game)) return;
    runVillageDay(guild, game);
}

async function runVillageDay(guild, game) {
    game.phase = 'day';
    game.dayVotes = new Map();
    const channel = await guild.channels.fetch(game.channelId).catch(() => null);
    if (!channel) return;
    const alive = [...game.players.entries()].filter(([, p]) => p.alive);

    await channel.send({
        flags: V2,
        components: [
            container(COL.purple, 'Discuss, then vote! Voting closes in 90 seconds.'),
            row({ type: 3, custom_id: `village:vote:${game.guildId}`, placeholder: 'Vote to eliminate...', options: alive.slice(0, 25).map(([id, p]) => ({ label: p.username, value: id })) }),
        ],
    });

    setTimeout(() => resolveVillageDay(guild, game), 90000);
}

async function resolveVillageDay(guild, game) {
    const channel = await guild.channels.fetch(game.channelId).catch(() => null);
    if (!channel) return;
    const tally = {};
    for (const target of game.dayVotes.values()) tally[target] = (tally[target] || 0) + 1;
    const sorted = Object.entries(tally).sort((a, b) => b[1] - a[1]);

    if (!sorted.length || (sorted[1] && sorted[0][1] === sorted[1][1])) {
        await channel.send(v2(COL.blue, '### 🤷 No majority — nobody is eliminated.'));
    } else {
        const [outId] = sorted[0];
        const outPlayer = game.players.get(outId);
        outPlayer.alive = false;
        const grave = await guild.channels.fetch(game.graveId).catch(() => null);
        if (grave) grave.permissionOverwrites.create(outId, { ViewChannel: true, SendMessages: true }).catch(() => {});
        await channel.send(v2(COL.orange, `### 🗳️ **${outPlayer.username}** was voted out! (was **${outPlayer.role}**)`));

        if (outPlayer.role === VILLAGE_ROLES.JOKER) {
            getAccount(outId).wallet += 25;
            await channel.send(v2(COL.gold, `## 🤡 ${outPlayer.username} WINS!`, { type: 14, divider: true }, 'The Joker was voted out and wins alone! +25 CrickCoins.'));
            return endVillageGame(guild, game);
        }
    }

    if (checkVillageWin(guild, game)) return;
    game.round++;
    runVillageNight(guild, game);
}

function checkVillageWin(guild, game) {
    const alive = [...game.players.values()].filter(p => p.alive);
    const evilAlive = alive.filter(p => EVIL_ROLES.includes(p.role)).length;
    const goodAlive = alive.length - evilAlive;

    if (evilAlive === 0) {
        payoutVillageWinners(game, p => !EVIL_ROLES.includes(p.role) && p.role !== VILLAGE_ROLES.JOKER);
        guild.channels.fetch(game.channelId).then(c => c?.send(v2(COL.green, '## 🎉 VILLAGE WINS!', { type: 14, divider: true }, 'All evil players have been eliminated. +25 CrickCoins to surviving villagers!')));
        endVillageGame(guild, game);
        return true;
    }
    if (evilAlive >= goodAlive) {
        payoutVillageWinners(game, p => EVIL_ROLES.includes(p.role));
        guild.channels.fetch(game.channelId).then(c => c?.send(v2(COL.red2, '## 🔪 EVIL WINS!', { type: 14, divider: true }, 'The Murderer and allies have overrun the village. +25 CrickCoins to evil players!')));
        endVillageGame(guild, game);
        return true;
    }
    return false;
}
function payoutVillageWinners(game, predicate) {
    for (const [id, p] of game.players) if (predicate(p)) getAccount(id).wallet += 25;
}
function endVillageGame(guild, game) {
    villageGames.delete(game.guildId);
    setTimeout(async () => {
        const c1 = await guild.channels.fetch(game.channelId).catch(() => null);
        const c2 = await guild.channels.fetch(game.graveId).catch(() => null);
        c1?.delete().catch(() => {});
        c2?.delete().catch(() => {});
    }, 30000);
}

// ============================================================
// PREFIX COMMANDS — ECONOMY / GAMES / MISC
// ============================================================
client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.content.startsWith(PREFIX) || !message.guild) return;
    const args = message.content.slice(PREFIX.length).trim().split(/\s+/);
    const cmd  = args.shift().toLowerCase();
    const send = (payload) => message.channel.send(payload);
    const acc  = getAccount(message.author.id);

    // ── -help ──
    if (cmd === 'help') {
        return send(v2(COL.blue, '## 📖 COMMAND LIST', { type: 14, divider: true },
            '**Economy:** `-bal` `-bank` `-reward` `-shop` `-loan` `-repay` `-bank-plan` `-interest` `-pay` `-top` `-gp` `-rp`\n' +
            '**Games:** `-mines` `-slots` `-blackjack` `-poker` `-gamble` `-coinflip` `-dice` `-roulette` `-crash` `-highlow`\n' +
            '**Misc:** `-say` `-createchannel` `-deletechannel` `-village`'));
    }

    // ════════════════ ECONOMY ════════════════
    if (cmd === 'bal' || cmd === 'balance') {
        const target = message.mentions.users.first() ?? message.author;
        const a = getAccount(target.id);
        return send(v2(COL.gold, `## 🪙 ${target.username}'s Balance`, { type: 14, divider: true },
            `**Wallet:** 🪙 ${fmt(a.wallet)}\n**Bank:** 🪙 ${fmt(a.bank)} / ${fmt(bankCap(a))} (${BANK_TIERS[a.bankTier].name})\n**Loan Owed:** 🪙 ${fmt(a.loan)}\n**Net Worth:** 🪙 ${fmt(netWorth(a))}`));
    }

    if (cmd === 'bank') {
        if (args[0] === 'deposit' || args[0] === 'withdraw') {
            const amt = parseInt(args[1]);
            if (!amt || amt <= 0) return send(v2Err('### ❌ Give a valid amount.'));
            if (args[0] === 'deposit') {
                if (acc.wallet < amt) return send(v2Err('### ❌ Not enough in wallet.'));
                if (acc.bank + amt > bankCap(acc)) return send(v2Err(`### ❌ Exceeds bank cap (${fmt(bankCap(acc))}). Upgrade with \`-bank-plan\`.`));
                acc.wallet -= amt; acc.bank += amt;
            } else {
                if (acc.bank < amt) return send(v2Err('### ❌ Not enough in bank.'));
                acc.bank -= amt; acc.wallet += amt;
            }
            return send(v2(COL.green, `### 🏦 ${args[0] === 'deposit' ? 'Deposited' : 'Withdrew'} 🪙 ${fmt(amt)}`, { type: 14, divider: true }, `Wallet: 🪙 ${fmt(acc.wallet)} · Bank: 🪙 ${fmt(acc.bank)}`));
        }
        return send(v2(COL.blue, '## 🏦 BANK', { type: 14, divider: true },
            `Balance: 🪙 ${fmt(acc.bank)} / ${fmt(bankCap(acc))} (${BANK_TIERS[acc.bankTier].name})\n\nUse \`-bank deposit <amt>\` / \`-bank withdraw <amt>\``));
    }

    if (cmd === 'bank-plan') {
        const btns = Object.entries(BANK_TIERS).filter(([k]) => k !== acc.bankTier).map(([k, t]) => btn(`${t.name} (cap ${fmt(t.cap)}) — ${t.cost ? fmt(t.cost) + ' 🪙' : 'Free'}`, 1, `bankplan:${k}`));
        return send({ flags: V2, components: [container(COL.blue, [`## 🏦 BANK PLANS`, { type: 14, divider: true }, `Current: **${BANK_TIERS[acc.bankTier].name}** (cap 🪙 ${fmt(bankCap(acc))})`]), row(...btns.slice(0, 5))] });
    }

    if (cmd === 'interest') {
        const cooldown = 6 * 60 * 60 * 1000;
        if (Date.now() - acc.lastInterest < cooldown) {
            const mins = Math.ceil((cooldown - (Date.now() - acc.lastInterest)) / 60000);
            return send(v2Err(`### ⏳ Claim again in ${mins} min.`));
        }
        const gain = Math.floor(acc.bank * 0.02);
        acc.bank += gain;
        acc.lastInterest = Date.now();
        return send(v2(COL.green, `### 📈 +🪙 ${fmt(gain)} interest!`, { type: 14, divider: true }, `New bank balance: 🪙 ${fmt(acc.bank)}`));
    }

    if (cmd === 'reward') {
        const cooldown = 30 * 60 * 1000;
        if (Date.now() - acc.lastReward < cooldown) {
            const mins = Math.ceil((cooldown - (Date.now() - acc.lastReward)) / 60000);
            return send(v2Err(`### ⏳ Next reward in ${mins} min.`));
        }
        const amt = Math.floor(Math.random() * 3) + 1;
        acc.wallet += amt;
        acc.lastReward = Date.now();
        return send(v2(COL.gold, `### 🎁 +🪙 ${amt} CrickCoins!`, { type: 14, divider: true }, `Balance: 🪙 ${fmt(acc.wallet)}`));
    }

    if (cmd === 'shop') {
        return send({
            flags: V2,
            components: [
                container(COL.gold, [
                    '## 🛒 CRICKCOIN SHOP', { type: 14, divider: true },
                    Object.values(SHOP_ITEMS).map(i => `${i.emoji} **${i.label}** — 🪙 ${fmt(i.cost)}`).join('\n'),
                ]),
                row(...Object.entries(SHOP_ITEMS).map(([k, i]) => btn(`${i.emoji} ${i.label}`, 1, `shop:buy:${k}`))),
            ],
        });
    }

    if (cmd === 'loan') {
        const amt = parseInt(args[0]);
        if (acc.loan > 0) return send(v2Err(`### ❌ Repay your existing loan first (🪙 ${fmt(acc.loan)} owed). Use \`-repay\`.`));
        if (!amt || amt <= 0 || amt > 500) return send(v2Err('### ❌ Loans are 1–500 CrickCoins.'));
        acc.loan   = Math.floor(amt * 1.1); // 10% interest
        acc.wallet += amt;
        return send(v2(COL.orange, `### 💸 LOAN APPROVED`, { type: 14, divider: true }, `Received: 🪙 ${fmt(amt)}\nYou owe: 🪙 **${fmt(acc.loan)}** (10% interest)`));
    }

    if (cmd === 'repay') {
        const amt = Math.min(parseInt(args[0]) || 0, acc.loan);
        if (!amt || acc.loan === 0) return send(v2Err('### ❌ Nothing to repay.'));
        if (acc.wallet < amt) return send(v2Err('### ❌ Not enough in wallet.'));
        acc.wallet -= amt; acc.loan -= amt;
        return send(v2(COL.green, `### ✅ Repaid 🪙 ${fmt(amt)}`, { type: 14, divider: true }, `Remaining debt: 🪙 ${fmt(acc.loan)}`));
    }

    if (cmd === 'pay') {
        const target = message.mentions.users.first();
        const amt = parseInt(args[1]);
        if (!target || target.bot || target.id === message.author.id) return send(v2Err('### ❌ Mention a valid user to pay.'));
        if (!amt || amt <= 0 || acc.wallet < amt) return send(v2Err('### ❌ Invalid amount or insufficient funds.'));
        acc.wallet -= amt;
        getAccount(target.id).wallet += amt;
        return send(v2(COL.green, `### 💸 Sent 🪙 ${fmt(amt)} to <@${target.id}>`));
    }

    if (cmd === 'top') {
        const top = [...economy.entries()].sort(([, a], [, b]) => netWorth(b) - netWorth(a)).slice(0, 10);
        const medals = ['🥇', '🥈', '🥉'];
        const lines = top.map(([id, a], i) => `${medals[i] ?? `**${i + 1}.**`} <@${id}> — 🪙 ${fmt(netWorth(a))}`).join('\n') || '*Nobody has an account yet.*';
        return send(v2(COL.gold, '## 🏆 RICHEST USERS', { type: 14, divider: true }, lines));
    }

    if (cmd === 'gp' || cmd === 'rp') {
        if (!isAdmin(message.member)) return send(v2Err('### ❌ Manage Server permission required.'));
        const target = message.mentions.users.first();
        const amt = parseInt(args[1]);
        if (!target || !amt || amt <= 0) return send(v2Err('### ❌ Usage: `-gp @user <amount>`'));
        const tAcc = getAccount(target.id);
        if (cmd === 'gp') tAcc.wallet += amt; else tAcc.wallet = Math.max(0, tAcc.wallet - amt);
        return send(v2(COL.green, `### ✅ ${cmd === 'gp' ? 'Gave' : 'Removed'} 🪙 ${fmt(amt)} ${cmd === 'gp' ? 'to' : 'from'} <@${target.id}>`, { type: 14, divider: true }, `New balance: 🪙 ${fmt(tAcc.wallet)}`));
    }

    // ════════════════ GAMES ════════════════
    const bet = parseInt(args[0]);
    const betGames = ['mines', 'slots', 'blackjack', 'bj', 'poker', 'gamble', 'coinflip', 'cf', 'dice', 'roulette', 'crash', 'highlow', 'hl'];
    if (betGames.includes(cmd)) {
        if (!bet || bet <= 0) return send(v2Err('### ❌ Specify a valid bet amount.'));
        if (acc.wallet < bet) return send(v2Err('### ❌ Insufficient CrickCoins in wallet.'));
    }

    if (cmd === 'mines') {
        const mines = 3;
        acc.wallet -= bet;
        const id = genId();
        const minePositions = shuffle([...Array(16).keys()]).slice(0, mines);
        sessions.set(id, { type: 'mines', userId: message.author.id, id, bet, mines, minePositions, revealed: [], ended: false });
        return send({ flags: V2, components: [container(COL.gold, [`### 💣 MINES — Bet: 🪙 ${fmt(bet)}`, { type: 14, divider: true }, `${mines} mines hidden among 16 tiles. Click safe tiles, cash out anytime!`]), ...buildMinesGrid(sessions.get(id))] });
    }

    if (cmd === 'slots') {
        acc.wallet -= bet;
        const SYMS = [{ s: '🍒', w: 40, p: 2 }, { s: '🍋', w: 30, p: 3 }, { s: '🍊', w: 20, p: 5 }, { s: '💎', w: 7, p: 10 }, { s: '7️⃣', w: 3, p: 20 }];
        const spin = () => { let r = Math.random() * 100; for (const x of SYMS) { if (r < x.w) return x; r -= x.w; } return SYMS[0]; };
        const spinMsg = await send(v2(COL.gold, '### 🎰 SLOTS — Spinning...', { type: 14, divider: true }, 'https://media.tenor.com/5f1Y1c6plTYAAAAC/slot-machine-casino.gif'));
        setTimeout(async () => {
            const reels = [spin(), spin(), spin()];
            let payout = 0, text;
            if (reels[0].s === reels[1].s && reels[1].s === reels[2].s) { payout = bet * reels[0].p; text = `🎉 **TRIPLE ${reels[0].s}!** Payout: 🪙 ${fmt(payout)}`; }
            else if (reels[0].s === reels[1].s || reels[1].s === reels[2].s || reels[0].s === reels[2].s) { payout = Math.floor(bet * 1.5); text = `✨ Pair match! Payout: 🪙 ${fmt(payout)}`; }
            else text = `😔 No match. Lost 🪙 ${fmt(bet)}.`;
            if (payout) getAccount(message.author.id).wallet += payout;
            await spinMsg.edit(v2(payout ? COL.green : COL.red, '### 🎰 SLOTS', { type: 14, divider: true }, `${reels.map(r => r.s).join(' | ')}\n\n${text}`));
        }, 1800);
        return;
    }

    if (cmd === 'blackjack' || cmd === 'bj') {
        acc.wallet -= bet;
        const deck = buildDeck();
        const player = [deck.pop(), deck.pop()];
        const dealer = [deck.pop(), deck.pop()];
        const id = genId();
        sessions.set(id, { type: 'blackjack', userId: message.author.id, id, bet, deck, player, dealer, ended: false });
        return send({ flags: V2, components: [container(COL.blue, [`### 🃏 BLACKJACK — Bet: 🪙 ${fmt(bet)}`, { type: 14, divider: true }, `**You:** ${handStr(player)} (${bjTotal(player)})\n**Dealer:** ${cardStr(dealer[0])} 🂠`]), ...bjRows(id, acc.wallet >= bet)] });
    }

    if (cmd === 'poker') {
        acc.wallet -= bet;
        const deck = buildDeck();
        const hand = [deck.pop(), deck.pop(), deck.pop(), deck.pop(), deck.pop()];
        const id = genId();
        sessions.set(id, { type: 'poker', userId: message.author.id, id, bet, deck, hand, held: [false, false, false, false, false], drawn: false });
        return send({ flags: V2, components: [container(COL.purple, [`### 🂡 VIDEO POKER — Bet: 🪙 ${fmt(bet)}`, { type: 14, divider: true }, `Hand: ${handStr(hand)}\nHold cards to keep, then Draw. Jacks-or-better pays!`]), ...pokerRows(sessions.get(id))] });
    }

    if (cmd === 'gamble') {
        acc.wallet -= bet;
        const win = Math.random() < 0.48;
        if (win) acc.wallet += bet * 2;
        return send(v2(win ? COL.green : COL.red, `### 🎲 GAMBLE`, { type: 14, divider: true }, win ? `🎉 You won! Payout: 🪙 ${fmt(bet * 2)}` : `😔 You lost 🪙 ${fmt(bet)}.`));
    }

    if (cmd === 'coinflip' || cmd === 'cf') {
        const guess = (args[1] || '').toLowerCase();
        if (!['heads', 'tails'].includes(guess)) return send(v2Err('### ❌ Usage: `-coinflip <bet> heads|tails`'));
        acc.wallet -= bet;
        const result = Math.random() < 0.5 ? 'heads' : 'tails';
        const win = result === guess && Math.random() < 0.96; // slight house edge
        if (win) acc.wallet += bet * 2;
        return send(v2(win ? COL.green : COL.red, `### 🪙 COINFLIP — ${result.toUpperCase()}`, { type: 14, divider: true }, win ? `🎉 Payout: 🪙 ${fmt(bet * 2)}` : `😔 Lost 🪙 ${fmt(bet)}.`));
    }

    if (cmd === 'dice') {
        acc.wallet -= bet;
        const p = Math.floor(Math.random() * 6) + 1 + Math.floor(Math.random() * 6) + 1;
        const h = Math.floor(Math.random() * 6) + 1 + Math.floor(Math.random() * 6) + 1;
        let text, payout = 0;
        if (p > h) { payout = Math.floor(bet * 1.9); text = `🎉 You win! Payout: 🪙 ${fmt(payout)}`; }
        else if (p === h) { payout = bet; text = `🤝 Push — bet returned.`; }
        else text = `😔 House wins. Lost 🪙 ${fmt(bet)}.`;
        if (payout) acc.wallet += payout;
        return send(v2(payout > bet ? COL.green : payout ? COL.blue : COL.red, `### 🎲 DICE`, { type: 14, divider: true }, `You rolled **${p}** · House rolled **${h}**\n${text}`));
    }

    if (cmd === 'roulette') {
        const choice = (args[1] || '').toLowerCase();
        if (!choice) return send(v2Err('### ❌ Usage: `-roulette <bet> <red|black|green|0-36>`'));
        acc.wallet -= bet;
        const RED = [1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36];
        const num = Math.floor(Math.random() * 37);
        const color = num === 0 ? 'green' : RED.includes(num) ? 'red' : 'black';
        let payout = 0;
        if (choice === color) payout = color === 'green' ? bet * 14 : bet * 2;
        else if (parseInt(choice) === num) payout = bet * 35;
        if (payout) acc.wallet += payout;
        return send(v2(payout ? COL.green : COL.red, `### 🎡 ROULETTE — ${num} (${color.toUpperCase()})`, { type: 14, divider: true }, payout ? `🎉 Payout: 🪙 ${fmt(payout)}` : `😔 Lost 🪙 ${fmt(bet)}.`));
    }

    if (cmd === 'crash') {
        acc.wallet -= bet;
        const crashPoint = Math.max(1.01, 0.99 / (1 - Math.random() * 0.97));
        const id = genId();
        const msg = await send({ flags: V2, components: [container(COL.gold, [`### 🚀 CRASH — Bet: 🪙 ${fmt(bet)}`, { type: 14, divider: true }, `Multiplier: **1.00x**`]), row(btn('💰 Cash Out', 3, `crash:${id}`))] });
        const game = { type: 'crash', userId: message.author.id, id, bet, multiplier: 1.0, ended: false };
        sessions.set(id, game);
        game.interval = setInterval(async () => {
            if (game.ended) return clearInterval(game.interval);
            game.multiplier += 0.08 + game.multiplier * 0.03;
            if (game.multiplier >= crashPoint) {
                game.ended = true;
                clearInterval(game.interval);
                sessions.delete(id);
                return msg.edit({ flags: V2, components: [container(COL.red, [`### 💥 CRASHED @ ${crashPoint.toFixed(2)}x`, { type: 14, divider: true }, `You lost 🪙 ${fmt(bet)} CrickCoins.`])] }).catch(() => {});
            }
            msg.edit({ flags: V2, components: [container(COL.gold, [`### 🚀 CRASH — Bet: 🪙 ${fmt(bet)}`, { type: 14, divider: true }, `Multiplier: **${game.multiplier.toFixed(2)}x**`]), row(btn('💰 Cash Out', 3, `crash:${id}`))] }).catch(() => {});
        }, 1000);
        return;
    }

    if (cmd === 'highlow' || cmd === 'hl') {
        acc.wallet -= bet;
        const deck = buildDeck();
        const current = deck.pop();
        const id = genId();
        sessions.set(id, { type: 'highlow', userId: message.author.id, id, bet, deck, current, multiplier: 1, ended: false });
        return send({ flags: V2, components: [container(COL.gold, [`### 🔼🔽 HIGH-LOW — Bet: 🪙 ${fmt(bet)}`, { type: 14, divider: true }, `Current card: **${cardStr(current)}**\nWill the next card be higher or lower?`]), ...hlRows(id, false)] });
    }

    // ════════════════ MISC ════════════════
    if (cmd === 'say') {
        if (!isAdmin(message.member)) return send(v2Err('### ❌ Manage Server permission required.'));
        const channel = message.mentions.channels.first() ?? message.channel;
        const text = args.slice(message.mentions.channels.first() ? 1 : 0).join(' ');
        if (!text) return send(v2Err('### ❌ Usage: `-say [#channel] <message>`'));
        await channel.send(text);
        return message.react('✅').catch(() => {});
    }

    if (cmd === 'createchannel') {
        if (!isAdmin(message.member)) return send(v2Err('### ❌ Manage Server permission required.'));
        const name = args.join('-').toLowerCase();
        if (!name) return send(v2Err('### ❌ Usage: `-createchannel <name>`'));
        const ch = await message.guild.channels.create({ name, type: ChannelType.GuildText }).catch(() => null);
        if (!ch) return send(v2Err('### ❌ Failed — check my Manage Channels permission.'));
        return send(v2(COL.green, `### ✅ Created ${ch}`));
    }

    if (cmd === 'deletechannel') {
        if (!isAdmin(message.member)) return send(v2Err('### ❌ Manage Server permission required.'));
        const channel = message.mentions.channels.first();
        if (!channel) return send(v2Err('### ❌ Mention the channel to delete.'));
        await channel.delete().catch(() => {});
        return send(v2(COL.orange, `### 🗑️ Channel deleted.`));
    }

    if (cmd === 'village') {
        const sub = (args[0] || '').toLowerCase();
        const guildId = message.guild.id;

        if (sub === 'start') {
            if (villageGames.has(guildId)) return send(v2Err('### ❌ A Village game is already active in this server.'));
            const game = { guildId, host: message.author.id, phase: 'lobby', players: new Map([[message.author.id, { username: message.author.username, role: null, alive: true }]]) };
            villageGames.set(guildId, game);
            return send(lobbyEmbed(game));
        }
        if (sub === 'cancel') {
            const game = villageGames.get(guildId);
            if (!game) return send(v2Err('### ❌ No active game.'));
            if (!isAdmin(message.member) && message.author.id !== game.host) return send(v2Err('### ❌ Only the host or an admin can cancel.'));
            if (game.channelId) endVillageGame(message.guild, game); else villageGames.delete(guildId);
            return send(v2(COL.orange, '### 🛑 Village game cancelled.'));
        }
        return send(v2Err('### ❌ Usage: `-village start` or `-village cancel`'));
    }
});

// Keep the bot alive if any single interaction throws
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
process.on('uncaughtException',  (err) => console.error('[uncaughtException]', err));
client.on('error', (err) => console.error('[client error]', err));

client.login(TOKEN);
