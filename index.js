import { Client, REST, Routes } from 'discord.js';
import express from 'express';
import { Chess } from 'chess.js';

const app = express();
app.get('/', (req, res) => res.send('CricketCave V2 Raw is Live!'));
app.listen(process.env.PORT || 10000);

const TOKEN = "MTQ5MjA3ODg0MzYyNjkxMzkyMw.GOB80O.Gerw2oxlkQLpJAr3IDdXNzAdPIt8iUfrrkrjV0";
const GROQ_KEY = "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";
const CLIENT_ID = "1492078843626913923";

const client = new Client({ intents: [1, 32768, 512] });
const rest = new REST({ version: '10' }).setToken(TOKEN);

const activeChessGames = new Map();

const commands = [
    { name: 'ping', description: 'V2 Ping' },
    { name: 'ask', description: 'V2 AI', options: [{ type: 3, name: 'prompt', description: 'Query', required: true }] },
    { name: 'chess', description: 'V2 Chess', options: [{ type: 6, name: 'opponent', description: 'Target', required: true }] }
];

(async () => {
    try { await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands }); } catch (e) {}
})();

client.on('interactionCreate', async (int) => {
    // --- CHESS LOGIC ---
    if (int.isChatInputCommand() && int.commandName === 'chess') {
        const opp = int.options.getUser('opponent');
        const game = new Chess();
        activeChessGames.set(int.channelId, { white: int.user.id, black: opp.id, chess: game, strikes: 0 });

        const boardUrl = `https://lichess1.org/export/fen.gif?fen=${encodeURIComponent(game.fen())}`;

        return int.reply({
            flags: 32768,
            components: [
                { type: 17, accent_color: 1841069, components: [
                    { type: 10, content: "### ♟️ CHESS BOARD" },
                    { type: 14, divider: true },
                    { type: 10, content: `⚪ **White:** <@${int.user.id}>\n⚫ **Black:** <@${opp.id}>\n\n➡️ **Turn for:** <@${int.user.id}>\n⚠️ **Illegal Moves:** 0/5` },
                    { type: 10, content: boardUrl } // URL moved inside the V2 container
                ]},
                { type: 1, components: [
                    { type: 2, label: "Play Move!", style: 1, custom_id: "chess_play" },
                    { type: 2, label: "Resign", style: 4, custom_id: "chess_resign" }
                ]}
            ]
        });
    }

    // --- BUTTON HANDLER ---
    if (int.isButton()) {
        const data = activeChessGames.get(int.channelId);
        if (!data) return;

        if (int.customId === "chess_resign") {
            activeChessGames.delete(int.channelId);
            return int.update({ 
                flags: 32768,
                components: [{ type: 17, accent_color: 15548997, components: [{ type: 10, content: `### 🏳️ RESIGNED\n<@${int.user.id}> gave up.` }]}]
            });
        }

        if (int.customId === "chess_play") {
            const turnId = data.chess.turn() === 'w' ? data.white : data.black;
            if (int.user.id !== turnId) return int.reply({ content: "Not your turn!", ephemeral: true });

            await int.reply({ content: "Send your move (e.g. e4, Nf3)!", ephemeral: true });

            const collector = int.channel.createMessageCollector({ filter: m => m.author.id === turnId, time: 30000, max: 1 });
            collector.on('collect', async m => {
                try {
                    data.chess.move(m.content);
                    if (m.deletable) m.delete().catch(() => {});
                    
                    const isCheckmate = data.chess.isCheckmate();
                    const nextTurn = data.chess.turn() === 'w' ? data.white : data.black;
                    const boardUrl = `https://lichess1.org/export/fen.gif?fen=${encodeURIComponent(data.chess.fen())}`;

                    await int.message.edit({
                        flags: 32768,
                        components: [
                            { type: 17, accent_color: 1841069, components: [
                                { type: 10, content: isCheckmate ? "### 🏆 CHECKMATE" : "### ♟️ CHESS BOARD" },
                                { type: 14, divider: true },
                                { type: 10, content: `⚪ **White:** <@${data.white}>\n⚫ **Black:** <@${data.black}>\n\n➡️ **Turn for:** <@${nextTurn}>\n⚠️ **Illegal Moves:** ${data.strikes}/5` },
                                { type: 10, content: boardUrl } // URL moved inside the V2 container
                            ]},
                            { type: 1, components: [
                                { type: 2, label: "Play Move!", style: 1, custom_id: "chess_play", disabled: isCheckmate },
                                { type: 2, label: "Resign", style: 4, custom_id: "chess_resign", disabled: isCheckmate }
                            ]}
                        ]
                    });
                } catch (e) {
                    data.strikes++;
                    if (data.strikes >= 5) {
                        activeChessGames.delete(int.channelId);
                        return int.message.edit({ flags: 32768, components: [{ type: 17, accent_color: 15548997, components: [{ type: 10, content: "🚨 **DQ: Too many illegal moves.**" }]}]});
                    }
                    await int.followUp({ content: `❌ Illegal Move! (${data.strikes}/5)`, ephemeral: true });
                }
            });
        }
    }

    // --- PING / ASK (RAW V2) ---
    if (int.isChatInputCommand() && int.commandName === 'ping') {
        return int.reply({
            flags: 32768,
            components: [{ type: 17, accent_color: 1841069, components: [
                { type: 10, content: "### 📡 LATENCY" },
                { type: 14, divider: true },
                { type: 10, content: `Delay: \`${Date.now() - int.createdTimestamp}ms\`` }
            ]}]
        });
    }

    if (int.isChatInputCommand() && int.commandName === 'ask') {
        await int.deferReply();
        const prompt = int.options.getString('prompt');
        const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: { "Authorization": `Bearer ${GROQ_KEY}`, "Content-Type": "application/json" },
            body: JSON.stringify({ model: "llama-3.1-8b-instant", messages: [{ role: "user", content: prompt }] })
        });
        const data = await res.json();
        return int.editReply({
            flags: 32768,
            components: [{ type: 17, accent_color: 1841069, components: [
                { type: 10, content: "### 👾 AI RESPONSE" },
                { type: 14, divider: true },
                { type: 10, content: data.choices[0].message.content.substring(0, 1000) }
            ]}]
        });
    }
});

client.login(TOKEN);

