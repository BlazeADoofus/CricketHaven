import { Client, REST, Routes, PermissionsBitField } from 'discord.js';
import express from 'express';
import { Chess } from 'chess.js';

// ============================================================
// EXPRESS
// ============================================================
const app = express();
app.get('/', (req, res) => res.send('CricketCave V2 Raw is Live!'));
app.listen(process.env.PORT || 10000);

// ============================================================
// CONSTANTS
// ============================================================
const TOKEN     = "MTQ5MjA3ODg0MzYyNjkxMzkyMw.GOB80O.Gerw2oxlkQLpJAr3IDdXNzAdPIt8iUfrrkrjV0";
const GROQ_KEY  = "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";
const CLIENT_ID = "1492078843626913923";

// ============================================================
// CLIENT
// Intents: GUILDS(1) | GUILD_MEMBERS(2) | GUILD_MESSAGES(512) | MESSAGE_CONTENT(32768)
// ⚠️  Enable "Server Members Intent" in Discord Developer Portal → Bot → Privileged Gateway Intents
// ============================================================
const client = new Client({ intents: [1, 2, 512, 32768] });
const rest   = new REST({ version: '10' }).setToken(TOKEN);

// ============================================================
// IN-MEMORY STORES  (resets on bot restart — use a DB for persistence)
// ============================================================
const activeChessGames = new Map();
// predictions: Map<userId, { matches: {matchId: teamCode}, winner: string|null, points: number }>
const predictions = new Map();

// ============================================================
// HELPERS
// ============================================================
const V2    = 32768;        // IS_COMPONENTS_V2 flag
const EPH   = 64;           // EPHEMERAL flag
const V2EPH = V2 | EPH;    // V2 + ephemeral (32832)

const COL = {
    blue:   1841069,   // info / chess
    red:    15548997,  // error
    green:  3066993,   // success / unmute
    orange: 15105570,  // mute / kick
    red2:   15158332,  // ban
    gold:   15844367,  // WWC gold theme
};

// Shorthand for ephemeral V2 error replies
function v2Error(msg) {
    return {
        flags: V2EPH,
        components: [{ type: 17, accent_color: COL.red, components: [{ type: 10, content: msg }] }],
    };
}

// Safely fetch a guild member via API (works without a full member cache)
async function fetchMember(guild, userId) {
    return guild?.members.fetch(userId).catch(() => null) ?? null;
}

// Get or create a user's prediction record
function getUserPreds(userId) {
    if (!predictions.has(userId)) {
        predictions.set(userId, { matches: {}, winner: null, points: 0 });
    }
    return predictions.get(userId);
}

// ============================================================
// ICC WOMEN'S T20 WORLD CUP 2026 — DATA
// Teams and fixtures based on standard T20 WC format (England, Jun–Jul 2026)
// Update WWC_MATCHES with actual official schedule as needed.
// ============================================================
const WWC_TEAMS = {
    AUS: { name: 'Australia',   flag: '🇦🇺', group: 'A' },
    IND: { name: 'India',       flag: '🇮🇳', group: 'A' },
    NZ:  { name: 'New Zealand', flag: '🇳🇿', group: 'A' },
    PAK: { name: 'Pakistan',    flag: '🇵🇰', group: 'A' },
    SL:  { name: 'Sri Lanka',   flag: '🇱🇰', group: 'A' },
    ENG: { name: 'England',     flag: '🏴󠁧󠁢󠁥󠁮󠁧󠁿', group: 'B' },
    SA:  { name: 'S. Africa',   flag: '🇿🇦', group: 'B' },
    WI:  { name: 'West Indies', flag: '🏝️',  group: 'B' },
    BAN: { name: 'Bangladesh',  flag: '🇧🇩', group: 'B' },
    IRE: { name: 'Ireland',     flag: '🇮🇪', group: 'B' },
};

// result: null = upcoming | string = winning team code (set via /setresult)
const WWC_MATCHES = [
    // ── Group Stage ──────────────────────────────────────────
    { id: 'M01', team1: 'ENG', team2: 'SA',  date: 'Jun 24', venue: "Lord's, London",  result: null },
    { id: 'M02', team1: 'AUS', team2: 'IND', date: 'Jun 24', venue: 'Edgbaston',        result: null },
    { id: 'M03', team1: 'WI',  team2: 'BAN', date: 'Jun 25', venue: 'The Oval',         result: null },
    { id: 'M04', team1: 'NZ',  team2: 'PAK', date: 'Jun 25', venue: 'Headingley',       result: null },
    { id: 'M05', team1: 'SL',  team2: 'IRE', date: 'Jun 26', venue: 'Bristol',          result: null },
    { id: 'M06', team1: 'IND', team2: 'NZ',  date: 'Jun 27', venue: 'Edgbaston',        result: null },
    { id: 'M07', team1: 'ENG', team2: 'WI',  date: 'Jun 27', venue: "Lord's, London",  result: null },
    { id: 'M08', team1: 'AUS', team2: 'PAK', date: 'Jun 28', venue: 'The Oval',         result: null },
    { id: 'M09', team1: 'SA',  team2: 'BAN', date: 'Jun 28', venue: 'Headingley',       result: null },
    { id: 'M10', team1: 'IND', team2: 'SL',  date: 'Jun 29', venue: 'Bristol',          result: null },
    { id: 'M11', team1: 'ENG', team2: 'BAN', date: 'Jun 30', venue: "Lord's, London",  result: null },
    { id: 'M12', team1: 'AUS', team2: 'NZ',  date: 'Jun 30', venue: 'Edgbaston',        result: null },
    { id: 'M13', team1: 'SA',  team2: 'IRE', date: 'Jul 01', venue: 'The Oval',         result: null },
    { id: 'M14', team1: 'PAK', team2: 'SL',  date: 'Jul 01', venue: 'Headingley',       result: null },
    { id: 'M15', team1: 'WI',  team2: 'IRE', date: 'Jul 02', venue: 'Bristol',          result: null },
    { id: 'M16', team1: 'IND', team2: 'PAK', date: 'Jul 02', venue: 'Edgbaston',        result: null },
    { id: 'M17', team1: 'ENG', team2: 'IRE', date: 'Jul 03', venue: "Lord's, London",  result: null },
    { id: 'M18', team1: 'AUS', team2: 'SL',  date: 'Jul 03', venue: 'The Oval',         result: null },
    { id: 'M19', team1: 'NZ',  team2: 'SL',  date: 'Jul 04', venue: 'Headingley',       result: null },
    { id: 'M20', team1: 'WI',  team2: 'SA',  date: 'Jul 04', venue: 'Bristol',          result: null },
    // ── Knockouts (teams TBD — update with /setresult once qualified) ──
    { id: 'SF1', team1: 'TBD', team2: 'TBD', date: 'Jul 08', venue: 'Edgbaston',       result: null, label: '🔥 Semi Final 1' },
    { id: 'SF2', team1: 'TBD', team2: 'TBD', date: 'Jul 09', venue: "Lord's, London",  result: null, label: '🔥 Semi Final 2' },
    { id: 'FIN', team1: 'TBD', team2: 'TBD', date: 'Jul 12', venue: "Lord's, London",  result: null, label: '🏆 FINAL'         },
];

// ============================================================
// SLASH COMMAND DEFINITIONS
// ============================================================
const commands = [

    // ── Existing ─────────────────────────────────────────────
    { name: 'ping',  description: 'V2 Ping' },
    {
        name: 'ask', description: 'V2 AI',
        options: [{ type: 3, name: 'prompt', description: 'Query', required: true }],
    },
    {
        name: 'chess', description: 'V2 Chess',
        options: [{ type: 6, name: 'opponent', description: 'Target', required: true }],
    },

    // ── Moderation ───────────────────────────────────────────
    {
        name: 'mute', description: '🔇 Timeout a member',
        default_member_permissions: String(PermissionsBitField.Flags.ModerateMembers),
        options: [
            { type: 6, name: 'user',     description: 'Member to mute',                         required: true  },
            { type: 4, name: 'duration', description: 'Duration in minutes (default 10, max 40320)', required: false },
            { type: 3, name: 'reason',   description: 'Reason for mute',                         required: false },
        ],
    },
    {
        name: 'unmute', description: '🔊 Remove a member\'s timeout',
        default_member_permissions: String(PermissionsBitField.Flags.ModerateMembers),
        options: [
            { type: 6, name: 'user',   description: 'Member to unmute', required: true  },
            { type: 3, name: 'reason', description: 'Reason',           required: false },
        ],
    },
    {
        name: 'kick', description: '👢 Kick a member from the server',
        default_member_permissions: String(PermissionsBitField.Flags.KickMembers),
        options: [
            { type: 6, name: 'user',   description: 'Member to kick', required: true  },
            { type: 3, name: 'reason', description: 'Reason',         required: false },
        ],
    },
    {
        name: 'ban', description: '🔨 Permanently ban a member',
        default_member_permissions: String(PermissionsBitField.Flags.BanMembers),
        options: [
            { type: 6, name: 'user',   description: 'Member to ban', required: true  },
            { type: 3, name: 'reason', description: 'Reason',        required: false },
        ],
    },

    // ── WWC 2026 Predictions ─────────────────────────────────
    { name: 'predict',     description: "🏏 Open the ICC Women's T20 WC 2026 match predictor" },
    { name: 'leaderboard', description: "🏅 WWC 2026 prediction leaderboard" },
    { name: 'mypicks',     description: "🎯 View your own WWC predictions (private)" },
    {
        name: 'pickwinner', description: "🏆 Predict the ICC Women's T20 WC 2026 champion",
        options: [{
            type: 3, name: 'team', description: 'Team', required: true,
            choices: Object.entries(WWC_TEAMS).map(([k, v]) => ({ name: `${v.flag} ${v.name}`, value: k })),
        }],
    },
    {
        name: 'schedule', description: "📅 ICC Women's T20 WC 2026 match schedule",
        options: [{ type: 4, name: 'page', description: 'Page number (5 matches per page)', required: false }],
    },
    {
        name: 'setresult', description: '✅ [Admin] Set a match result and award prediction points',
        default_member_permissions: String(PermissionsBitField.Flags.Administrator),
        options: [
            { type: 3, name: 'match_id', description: 'Match ID — e.g. M01, M12, SF1, FIN', required: true },
            {
                type: 3, name: 'winner', description: 'Winning team', required: true,
                choices: Object.entries(WWC_TEAMS).map(([k, v]) => ({ name: `${v.flag} ${v.name}`, value: k })),
            },
        ],
    },
];

(async () => {
    try   { await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands }); }
    catch (e) { console.error('[Command Registration]', e); }
})();

// ============================================================
// INTERACTION HANDLER
// ============================================================
client.on('interactionCreate', async (int) => {

    // ──────────────────────────────────────────────────────────
    // /chess
    // ──────────────────────────────────────────────────────────
    if (int.isChatInputCommand() && int.commandName === 'chess') {
        const opp  = int.options.getUser('opponent');
        const game = new Chess();
        activeChessGames.set(int.channelId, { white: int.user.id, black: opp.id, chess: game, strikes: 0 });

        const boardUrl = `https://lichess1.org/export/fen.gif?fen=${encodeURIComponent(game.fen())}`;
        return int.reply({
            flags: V2,
            components: [
                { type: 17, accent_color: COL.blue, components: [
                    { type: 10, content: '### ♟️ CHESS BOARD' },
                    { type: 14, divider: true },
                    { type: 10, content: `⚪ **White:** <@${int.user.id}>\n⚫ **Black:** <@${opp.id}>\n\n➡️ **Turn for:** <@${int.user.id}>\n⚠️ **Illegal Moves:** 0/5` },
                    { type: 10, content: boardUrl },
                ]},
                { type: 1, components: [
                    { type: 2, label: 'Play Move!', style: 1, custom_id: 'chess_play'   },
                    { type: 2, label: 'Resign',     style: 4, custom_id: 'chess_resign' },
                ]},
            ],
        });
    }

    // ──────────────────────────────────────────────────────────
    // BUTTON INTERACTIONS
    // ──────────────────────────────────────────────────────────
    if (int.isButton()) {
        const cid = int.customId;

        // ── WWC prediction pick: custom_id = "predict_pick:MATCHID:TEAMCODE" ──
        if (cid.startsWith('predict_pick:')) {
            const [, matchId, teamCode] = cid.split(':');
            const match = WWC_MATCHES.find(m => m.id === matchId);
            const team  = WWC_TEAMS[teamCode];

            if (!match || match.result || !team) {
                return int.update({
                    flags: V2,
                    components: [{ type: 17, accent_color: COL.red, components: [
                        { type: 10, content: '### ❌ Predictions Closed\nThis match already has a result or is invalid.' },
                    ]}],
                });
            }

            const t1 = WWC_TEAMS[match.team1];
            const t2 = WWC_TEAMS[match.team2];

            getUserPreds(int.user.id).matches[matchId] = teamCode;

            return int.update({
                flags: V2,
                components: [{ type: 17, accent_color: COL.gold, components: [
                    { type: 10, content: '### ✅ PREDICTION LOCKED IN' },
                    { type: 14, divider: true },
                    { type: 10, content:
                        `**Match:** \`${matchId}\` — ${t1.flag} ${t1.name} vs ${t2.flag} ${t2.name}\n` +
                        `**Your Pick:** ${team.flag} **${team.name}**\n` +
                        `📅 ${match.date} · 📍 ${match.venue}\n\n` +
                        `*+10 pts when an admin sets the result via \`/setresult\`.*\n` +
                        `*Use \`/pickwinner\` to also predict the overall champion for +25 pts.*`
                    },
                ]}],
            });
        }

        // ── Chess buttons (must come AFTER predict_pick check) ──
        const data = activeChessGames.get(int.channelId);
        if (!data) return;

        if (cid === 'chess_resign') {
            activeChessGames.delete(int.channelId);
            return int.update({
                flags: V2,
                components: [{ type: 17, accent_color: COL.red, components: [
                    { type: 10, content: `### 🏳️ RESIGNED\n<@${int.user.id}> gave up.` },
                ]}],
            });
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
                            { type: 17, accent_color: COL.blue, components: [
                                { type: 10, content: isCheckmate ? '### 🏆 CHECKMATE' : '### ♟️ CHESS BOARD' },
                                { type: 14, divider: true },
                                { type: 10, content: `⚪ **White:** <@${data.white}>\n⚫ **Black:** <@${data.black}>\n\n➡️ **Turn for:** <@${nextTurn}>\n⚠️ **Illegal Moves:** ${data.strikes}/5` },
                                { type: 10, content: boardUrl },
                            ]},
                            { type: 1, components: [
                                { type: 2, label: 'Play Move!', style: 1, custom_id: 'chess_play',   disabled: isCheckmate },
                                { type: 2, label: 'Resign',     style: 4, custom_id: 'chess_resign', disabled: isCheckmate },
                            ]},
                        ],
                    });
                } catch {
                    data.strikes++;
                    if (data.strikes >= 5) {
                        activeChessGames.delete(int.channelId);
                        return int.message.edit({ flags: V2, components: [{ type: 17, accent_color: COL.red, components: [{ type: 10, content: '🚨 **DQ: Too many illegal moves.**' }] }] });
                    }
                    await int.followUp({ content: `❌ Illegal Move! (${data.strikes}/5)`, ephemeral: true });
                }
            });
        }

        return; // no further processing for buttons
    }

    // ──────────────────────────────────────────────────────────
    // STRING SELECT MENUS
    // ──────────────────────────────────────────────────────────
    if (int.isStringSelectMenu() && int.customId === 'wwc_match_select') {
        const matchId = int.values[0];
        const match   = WWC_MATCHES.find(m => m.id === matchId);
        if (!match) return int.update({ flags: V2, components: [{ type: 17, accent_color: COL.red, components: [{ type: 10, content: '### ❌ Match not found.' }] }] });

        const isTBD = match.team1 === 'TBD';
        const t1    = isTBD ? null : WWC_TEAMS[match.team1];
        const t2    = isTBD ? null : WWC_TEAMS[match.team2];
        const vsStr = isTBD ? 'TBD vs TBD' : `${t1.flag} **${t1.name}** vs ${t2.flag} **${t2.name}**`;

        let statusStr;
        if (match.result) {
            const w = WWC_TEAMS[match.result];
            statusStr = `✅ **Result:** ${w.flag} ${w.name} won!`;
        } else if (isTBD) {
            statusStr = '🔒 Teams TBD — check back closer to the match.';
        } else {
            statusStr = '⏳ **Upcoming** — predictions open!';
        }

        const components = [
            { type: 17, accent_color: COL.gold, components: [
                { type: 10, content: `### 🏏 ${match.label ?? `Match ${match.id}`}` },
                { type: 14, divider: true },
                { type: 10, content:
                    `${vsStr}\n📅 ${match.date} · 📍 ${match.venue}\n\n${statusStr}` +
                    (!match.result && !isTBD ? '\n\n**Pick your winner ↓**' : '')
                },
            ]},
        ];

        // Team pick buttons only when match is live & teams are known
        if (!match.result && !isTBD) {
            components.push({ type: 1, components: [
                { type: 2, label: `${t1.flag} ${t1.name}`, style: 1, custom_id: `predict_pick:${match.id}:${match.team1}` },
                { type: 2, label: `${t2.flag} ${t2.name}`, style: 2, custom_id: `predict_pick:${match.id}:${match.team2}` },
            ]});
        }

        return int.update({ flags: V2, components });
    }

    // ──────────────────────────────────────────────────────────
    // /ping
    // ──────────────────────────────────────────────────────────
    if (int.isChatInputCommand() && int.commandName === 'ping') {
        return int.reply({
            flags: V2,
            components: [{ type: 17, accent_color: COL.blue, components: [
                { type: 10, content: '### 📡 LATENCY' },
                { type: 14, divider: true },
                { type: 10, content: `Delay: \`${Date.now() - int.createdTimestamp}ms\`` },
            ]}],
        });
    }

    // ──────────────────────────────────────────────────────────
    // /ask
    // ──────────────────────────────────────────────────────────
    if (int.isChatInputCommand() && int.commandName === 'ask') {
        await int.deferReply();
        const prompt  = int.options.getString('prompt');
        const aiRes   = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method:  'POST',
            headers: { Authorization: `Bearer ${GROQ_KEY}`, 'Content-Type': 'application/json' },
            body:    JSON.stringify({ model: 'llama-3.1-8b-instant', messages: [{ role: 'user', content: prompt }] }),
        });
        const aiData = await aiRes.json();
        return int.editReply({
            flags: V2,
            components: [{ type: 17, accent_color: COL.blue, components: [
                { type: 10, content: '### 👾 AI RESPONSE' },
                { type: 14, divider: true },
                { type: 10, content: aiData.choices[0].message.content.substring(0, 1000) },
            ]}],
        });
    }

    // ──────────────────────────────────────────────────────────
    // MODERATION — /mute
    // ──────────────────────────────────────────────────────────
    if (int.isChatInputCommand() && int.commandName === 'mute') {
        if (!int.guild) return int.reply(v2Error('### ❌ Server Only\nThis command only works inside a server.'));

        const target = int.options.getUser('user');
        const mins   = Math.min(Math.max(1, int.options.getInteger('duration') ?? 10), 40320);
        const reason = int.options.getString('reason') ?? 'No reason provided';
        const member = await fetchMember(int.guild, target.id);

        if (!member)             return int.reply(v2Error('### ❌ Member Not Found\nThat user is not in this server.'));
        if (!member.moderatable) return int.reply(v2Error('### ❌ Cannot Moderate\nEnsure my role is above theirs in the hierarchy.'));

        await member.timeout(mins * 60_000, reason);

        return int.reply({
            flags: V2,
            components: [{ type: 17, accent_color: COL.orange, components: [
                { type: 10, content: '### 🔇 MEMBER MUTED' },
                { type: 14, divider: true },
                { type: 10, content:
                    `**User:** <@${target.id}>\n` +
                    `**Duration:** ${mins} minute(s)\n` +
                    `**Reason:** ${reason}\n` +
                    `**Moderator:** <@${int.user.id}>`
                },
            ]}],
        });
    }

    // ── /unmute ──
    if (int.isChatInputCommand() && int.commandName === 'unmute') {
        if (!int.guild) return int.reply(v2Error('### ❌ Server Only\nThis command only works inside a server.'));

        const target = int.options.getUser('user');
        const reason = int.options.getString('reason') ?? 'No reason provided';
        const member = await fetchMember(int.guild, target.id);

        if (!member)             return int.reply(v2Error('### ❌ Member Not Found\nThat user is not in this server.'));
        if (!member.moderatable) return int.reply(v2Error('### ❌ Cannot Moderate\nEnsure my role is above theirs in the hierarchy.'));

        await member.timeout(null, reason); // null = remove timeout

        return int.reply({
            flags: V2,
            components: [{ type: 17, accent_color: COL.green, components: [
                { type: 10, content: '### 🔊 MEMBER UNMUTED' },
                { type: 14, divider: true },
                { type: 10, content:
                    `**User:** <@${target.id}>\n` +
                    `**Reason:** ${reason}\n` +
                    `**Moderator:** <@${int.user.id}>`
                },
            ]}],
        });
    }

    // ── /kick ──
    if (int.isChatInputCommand() && int.commandName === 'kick') {
        if (!int.guild) return int.reply(v2Error('### ❌ Server Only\nThis command only works inside a server.'));

        const target = int.options.getUser('user');
        const reason = int.options.getString('reason') ?? 'No reason provided';
        const member = await fetchMember(int.guild, target.id);

        if (!member)          return int.reply(v2Error('### ❌ Member Not Found\nThat user is not in this server.'));
        if (!member.kickable) return int.reply(v2Error('### ❌ Cannot Kick\nEnsure my role is above theirs in the hierarchy.'));

        await member.kick(reason);

        return int.reply({
            flags: V2,
            components: [{ type: 17, accent_color: COL.orange, components: [
                { type: 10, content: '### 👢 MEMBER KICKED' },
                { type: 14, divider: true },
                { type: 10, content:
                    `**User:** <@${target.id}> (${target.username})\n` +
                    `**Reason:** ${reason}\n` +
                    `**Moderator:** <@${int.user.id}>`
                },
            ]}],
        });
    }

    // ── /ban ──
    if (int.isChatInputCommand() && int.commandName === 'ban') {
        if (!int.guild) return int.reply(v2Error('### ❌ Server Only\nThis command only works inside a server.'));

        const target = int.options.getUser('user');
        const reason = int.options.getString('reason') ?? 'No reason provided';
        const member = await fetchMember(int.guild, target.id);

        if (!member)          return int.reply(v2Error('### ❌ Member Not Found\nThat user is not in this server.'));
        if (!member.bannable) return int.reply(v2Error('### ❌ Cannot Ban\nEnsure my role is above theirs in the hierarchy.'));

        await member.ban({ reason });

        return int.reply({
            flags: V2,
            components: [{ type: 17, accent_color: COL.red2, components: [
                { type: 10, content: '### 🔨 MEMBER BANNED' },
                { type: 14, divider: true },
                { type: 10, content:
                    `**User:** <@${target.id}> (${target.username})\n` +
                    `**Reason:** ${reason}\n` +
                    `**Moderator:** <@${int.user.id}>`
                },
            ]}],
        });
    }

    // ──────────────────────────────────────────────────────────
    // WWC PREDICTIONS — /predict
    // Shows a dropdown of all upcoming matches with known teams
    // ──────────────────────────────────────────────────────────
    if (int.isChatInputCommand() && int.commandName === 'predict') {
        const upcoming = WWC_MATCHES.filter(m => !m.result && m.team1 !== 'TBD');

        if (!upcoming.length) {
            return int.reply({
                flags: V2,
                components: [{ type: 17, accent_color: COL.gold, components: [
                    { type: 10, content: '### 🏏 No Open Matches\nAll group stage matches have concluded. Knockout fixtures will open once teams qualify.' },
                ]}],
            });
        }

        return int.reply({
            flags: V2,
            components: [
                { type: 17, accent_color: COL.gold, components: [
                    { type: 10, content: "### 🏏 ICC WOMEN'S T20 WORLD CUP 2026\n**Match Predictor**" },
                    { type: 14, divider: true },
                    { type: 10, content:
                        '🎯 **+10 pts** for each correct match pick\n' +
                        '🏆 **+25 pts** for picking the tournament champion via `/pickwinner`\n\n' +
                        'Select a match below to place your prediction:'
                    },
                ]},
                { type: 1, components: [{
                    type: 3,
                    custom_id: 'wwc_match_select',
                    placeholder: '📋 Choose a match...',
                    options: upcoming.slice(0, 25).map(m => ({
                        label:       `${m.id}: ${WWC_TEAMS[m.team1].name} vs ${WWC_TEAMS[m.team2].name}`,
                        description: `${m.date} · ${m.venue}`,
                        value:       m.id,
                        emoji:       { name: '🏏' },
                    })),
                }]},
            ],
        });
    }

    // ── /pickwinner ──
    if (int.isChatInputCommand() && int.commandName === 'pickwinner') {
        const code = int.options.getString('team');
        const team = WWC_TEAMS[code];
        if (!team) return int.reply(v2Error('### ❌ Invalid Team Code'));

        const pred = getUserPreds(int.user.id);
        const prev = pred.winner
            ? ` *(updated from ${WWC_TEAMS[pred.winner]?.flag} ${WWC_TEAMS[pred.winner]?.name})*`
            : '';
        pred.winner = code;

        return int.reply({
            flags: V2,
            components: [{ type: 17, accent_color: COL.gold, components: [
                { type: 10, content: '### 🏆 CHAMPION PICK LOCKED' },
                { type: 14, divider: true },
                { type: 10, content: `**Your Pick:** ${team.flag} **${team.name}**\n**Reward:** +25 pts if correct${prev}` },
            ]}],
        });
    }

    // ── /schedule ──
    if (int.isChatInputCommand() && int.commandName === 'schedule') {
        const page  = Math.max(1, int.options.getInteger('page') ?? 1);
        const pp    = 5;
        const total = Math.ceil(WWC_MATCHES.length / pp);
        const slice = WWC_MATCHES.slice((page - 1) * pp, page * pp);

        if (!slice.length) return int.reply(v2Error(`### ❌ Page ${page} doesn't exist\nMax page: **${total}**`));

        const lines = slice.map(m => {
            const isTBD  = m.team1 === 'TBD';
            const vs     = isTBD
                ? 'TBD vs TBD'
                : `${WWC_TEAMS[m.team1].flag} ${WWC_TEAMS[m.team1].name} vs ${WWC_TEAMS[m.team2].flag} ${WWC_TEAMS[m.team2].name}`;
            const status = m.result
                ? `✅ ${WWC_TEAMS[m.result].flag} ${WWC_TEAMS[m.result].name} won`
                : '⏳ Upcoming';
            const label  = m.label ? `${m.label} · ` : '';
            return `**[${m.id}]** ${label}${vs}\n📅 ${m.date} · 📍 ${m.venue} · ${status}`;
        }).join('\n\n');

        return int.reply({
            flags: V2,
            components: [{ type: 17, accent_color: COL.gold, components: [
                { type: 10, content: "### 📅 ICC Women's T20 WC 2026 — Schedule" },
                { type: 14, divider: true },
                { type: 10, content: lines },
                { type: 14, divider: true },
                { type: 10, content: `Page **${page} / ${total}** · Use \`/schedule page:N\` for more` },
            ]}],
        });
    }

    // ── /leaderboard ──
    if (int.isChatInputCommand() && int.commandName === 'leaderboard') {
        if (!predictions.size) {
            return int.reply({
                flags: V2,
                components: [{ type: 17, accent_color: COL.gold, components: [
                    { type: 10, content: "### 🏅 LEADERBOARD\nNo predictions yet — be the first!\n\nUse `/predict` to get started." },
                ]}],
            });
        }

        const medals = ['🥇', '🥈', '🥉'];
        const lines  = [...predictions.entries()]
            .sort(([, a], [, b]) => b.points - a.points)
            .slice(0, 10)
            .map(([uid, d], i) => {
                const picks    = Object.keys(d.matches).length;
                const champStr = d.winner
                    ? ` · 🏆 ${WWC_TEAMS[d.winner]?.flag} ${WWC_TEAMS[d.winner]?.name}`
                    : '';
                return `${medals[i] ?? `**${i + 1}.**`} <@${uid}> — **${d.points} pts** · ${picks} pick(s)${champStr}`;
            })
            .join('\n');

        return int.reply({
            flags: V2,
            components: [{ type: 17, accent_color: COL.gold, components: [
                { type: 10, content: "### 🏅 PREDICTION LEADERBOARD\nICC Women's T20 World Cup 2026" },
                { type: 14, divider: true },
                { type: 10, content: lines },
            ]}],
        });
    }

    // ── /mypicks ──
    if (int.isChatInputCommand() && int.commandName === 'mypicks') {
        const pred  = getUserPreds(int.user.id);
        const pairs = Object.entries(pred.matches);

        if (!pairs.length && !pred.winner) {
            return int.reply({
                flags: V2EPH,
                components: [{ type: 17, accent_color: COL.gold, components: [
                    { type: 10, content: "### 🎯 Your Predictions\nYou haven't made any predictions yet!\nUse `/predict` to get started." },
                ]}],
            });
        }

        const matchLines = pairs.map(([mid, tc]) => {
            const match = WWC_MATCHES.find(m => m.id === mid);
            const team  = WWC_TEAMS[tc];
            const check = match?.result
                ? (match.result === tc ? '✅ **+10 pts**' : '❌ Incorrect')
                : '⏳ Pending';
            return `**${mid}:** ${team?.flag ?? ''} ${team?.name ?? tc} — ${check}`;
        }).join('\n') || '*No match picks yet.*';

        const champLine = pred.winner
            ? `\n\n🏆 **Champion Pick:** ${WWC_TEAMS[pred.winner]?.flag} ${WWC_TEAMS[pred.winner]?.name}`
            : '\n\n🏆 **Champion Pick:** *none — use \`/pickwinner\`*';

        return int.reply({
            flags: V2EPH,
            components: [{ type: 17, accent_color: COL.gold, components: [
                { type: 10, content: '### 🎯 YOUR WWC 2026 PREDICTIONS' },
                { type: 14, divider: true },
                { type: 10, content: `${matchLines}${champLine}\n\n**Total Points:** ${pred.points}` },
            ]}],
        });
    }

    // ── /setresult (Admin only) ──
    if (int.isChatInputCommand() && int.commandName === 'setresult') {
        const matchId = int.options.getString('match_id').toUpperCase();
        const winner  = int.options.getString('winner').toUpperCase();
        const match   = WWC_MATCHES.find(m => m.id === matchId);

        if (!match)             return int.reply(v2Error(`### ❌ Match Not Found\nNo match with ID \`${matchId}\` exists.`));
        if (!WWC_TEAMS[winner]) return int.reply(v2Error(`### ❌ Invalid Team\nCode \`${winner}\` is not a valid team.`));
        if (match.result)       return int.reply(v2Error(`### ❌ Already Settled\n${matchId} result is already **${WWC_TEAMS[match.result]?.name}**.`));

        match.result = winner;

        // Award points to correct predictors
        let hits = 0;
        for (const [, p] of predictions) {
            if (p.matches[matchId] === winner)          { p.points += 10; hits++; }
            if (matchId === 'FIN' && p.winner === winner) p.points += 25;    // champion bonus
        }

        const wTeam = WWC_TEAMS[winner];
        return int.reply({
            flags: V2,
            components: [{ type: 17, accent_color: COL.green, components: [
                { type: 10, content: '### ✅ RESULT CONFIRMED' },
                { type: 14, divider: true },
                { type: 10, content:
                    `**Match:** \`${matchId}\`\n` +
                    `**Winner:** ${wTeam.flag} **${wTeam.name}**\n` +
                    `**Correct Predictions:** ${hits} user(s) awarded **+10 pts** each` +
                    (matchId === 'FIN' ? '\n🏆 Champion pickers also received **+25 pts**!' : '')
                },
            ]}],
        });
    }
});

client.login(TOKEN);
