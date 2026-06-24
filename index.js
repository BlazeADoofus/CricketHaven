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
            headers: { Authorization: `Bearer ${GROQ_KEY}`, 'Content-Type': 
