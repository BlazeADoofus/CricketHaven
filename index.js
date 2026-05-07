import { Client, REST, Routes } from 'discord.js';
import express from 'express';
import { Chess } from 'chess.js';

const app = express();
app.get('/', (req, res) => res.send('CricketCave V2 is Live!'));
app.listen(process.env.PORT || 10000);

const TOKEN = "MTQ5MjA3ODg0MzYyNjkxMzkyMw.GOB80O.Gerw2oxlkQLpJAr3IDdXNzAdPIt8iUfrrkrjV0";
const GROQ_KEY = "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";
const CLIENT_ID = "1492078843626913923";

const client = new Client({ intents: [1, 32768, 512] }); // Guilds, Messages, Content
const rest = new REST({ version: '10' }).setToken(TOKEN);

const activeChessGames = new Map();

const commands = [
    { name: 'ping', description: 'Latency' },
    { name: 'ask', description: 'AI Query', options: [{ type: 3, name: 'prompt', description: 'Question', required: true }] },
    { name: 'chess', description: 'Start a match', options: [{ type: 6, name: 'opponent', description: 'Target', required: true }] }
];

(async () => {
    try { await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands }); } 
    catch (e) { console.error(e); }
})();

// --- V2 COMPONENT BUILDER ---
const buildV2 = (title, lines, color = 1841069) => {
    const components = [{ type: 10, content: `### ${title}` }, { type: 14, divider: true }];
    lines.forEach(line => components.push({ type: 10, content: line }));
    return [{ type: 1, components: [{ type: 17, accent_color: color, components }] }];
};

client.on('interactionCreate', async (int) => {
    if (int.isChatInputCommand()) {
        // --- PING ---
        if (int.commandName === 'ping') {
            return int.reply({ components: buildV2("📡 LATENCY", [`• Delay: \`${Date.now() - int.createdTimestamp}ms\``]) });
        }

        // --- ASK ---
        if (int.commandName === 'ask') {
            await int.deferReply();
            const prompt = int.options.getString('prompt');
            const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
                method: "POST",
                headers: { "Authorization": `Bearer ${GROQ_KEY}`, "Content-Type": "application/json" },
                body: JSON.stringify({ model: "llama-3.1-8b-instant", messages: [{ role: "user", content: prompt }] })
            });
            const data = await res.json();
            return int.editReply({ components: buildV2("👾 AI RESPONSE", [data.choices[0].message.content.substring(0, 500)]) });
        }

        // --- CHESS CHALLENGE ---
        if (int.commandName === 'chess') {
            const opp = int.options.getUser('opponent');
            if (activeChessGames.has(int.channelId)) return int.reply({ content: "Game already running.", ephemeral: true });

            const game = new Chess();
            const gameData = { white: int.user.id, black: opp.id, chess: game, strikes: 0 };
            activeChessGames.set(int.channelId, gameData);

            const boardUrl = `https://lichess1.org/export/fen.gif?fen=${encodeURIComponent(game.fen())}`;
            
            return int.reply({
                content: boardUrl,
                components: [
                    ...buildV2("CHESS BOARD", [
                        `⚪ **White:** <@${int.user.id}>`,
                        `⚫ **Black:** <@${opp.id}>`,
                        `➡️ **Turn for:** <@${int.user.id}>`,
                        `⚠️ **Illegal Moves:** 0/5`
                    ]),
                    {
                        type: 1, components: [
                            { type: 2, label: "Play Move!", style: 1, custom_id: "chess_play" },
                            { type: 2, label: "Resign", style: 4, custom_id: "chess_resign" }
                        ]
                    }
                ]
            });
        }
    }

    if (int.isButton()) {
        const gameData = activeChessGames.get(int.channelId);
        if (!gameData) return int.reply({ content: "No active game.", ephemeral: true });

        // --- RESIGN LOGIC ---
        if (int.customId === "chess_resign") {
            if (int.user.id !== gameData.white && int.user.id !== gameData.black) return int.reply({ content: "Not your game.", ephemeral: true });
            activeChessGames.delete(int.channelId);
            return int.update({ 
                content: "🏳️ **Game Ended.**", 
                components: buildV2("RESIGNATION", [`<@${int.user.id}> has resigned. Match over.`], 15548997) 
            });
        }

        // --- PLAY MOVE LOGIC ---
        if (int.customId === "chess_play") {
            const isWhite = gameData.chess.turn() === 'w';
            const turnId = isWhite ? gameData.white : gameData.black;

            if (int.user.id !== turnId) return int.reply({ content: "It's not your turn!", ephemeral: true });

            await int.reply({ content: "⌨️ **Send your move in chess notation (e.g. e4, Nf3, O-O)!**", ephemeral: true });

            const filter = m => m.author.id === turnId;
            const collector = int.channel.createMessageCollector({ filter, time: 30000, max: 1 });

            collector.on('collect', async m => {
                try {
                    gameData.chess.move(m.content);
                    if (m.deletable) m.delete().catch(() => {});

                    const isCheckmate = gameData.chess.isCheckmate();
                    const newBoard = `https://lichess1.org/export/fen.gif?fen=${encodeURIComponent(gameData.chess.fen())}`;
                    
                    const nextTurn = gameData.chess.turn() === 'w' ? gameData.white : gameData.black;

                    const updatePayload = {
                        content: newBoard,
                        components: [
                            ...buildV2(isCheckmate ? "🏆 CHECKMATE" : "CHESS BOARD", [
                                `⚪ **White:** <@${gameData.white}>`,
                                `⚫ **Black:** <@${gameData.black}>`,
                                `➡️ **Turn for:** <@${nextTurn}>`,
                                `⚠️ **Illegal Moves:** ${gameData.strikes}/5`
                            ]),
                            {
                                type: 1, components: [
                                    { type: 2, label: "Play Move!", style: 1, custom_id: "chess_play", disabled: isCheckmate },
                                    { type: 2, label: "Resign", style: 4, custom_id: "chess_resign", disabled: isCheckmate }
                                ]
                            }
                        ]
                    };

                    if (isCheckmate) activeChessGames.delete(int.channelId);
                    await int.message.edit(updatePayload);

                } catch (e) {
                    gameData.strikes++;
                    if (gameData.strikes >= 5) {
                        activeChessGames.delete(int.channelId);
                        return int.message.edit({ content: "🚨 **Game Over: Too many illegal moves.**", components: [] });
                    }
                    await int.followUp({ content: `❌ **Illegal move!** Strike ${gameData.strikes}/5.`, ephemeral: true });
                    
                    // Refresh board to show updated strikes
                    await int.message.edit({
                        components: [
                            ...buildV2("CHESS BOARD", [
                                `⚪ **White:** <@${gameData.white}>`,
                                `⚫ **Black:** <@${gameData.black}>`,
                                `➡️ **Turn for:** <@${turnId}>`,
                                `⚠️ **Illegal Moves:** ${gameData.strikes}/5`
                            ]),
                            { type: 1, components: [{ type: 2, label: "Play Move!", style: 1, custom_id: "chess_play" }, { type: 2, label: "Resign", style: 4, custom_id: "chess_resign" }] }
                        ]
                    });
                }
            });
        }
    }
});

client.login(TOKEN);
            
