import { Client, REST, Routes } from 'discord.js';
import express from 'express';
import { Chess } from 'chess.js';

// --- RENDER HEARTBEAT ---
const app = express();
app.get('/', (req, res) => res.send('CricketCave is Online!'));
app.listen(process.env.PORT || 10000, () => console.log("Web server active."));

// --- CREDENTIALS ---
const TOKEN = "MTQ5MjA3ODg0MzYyNjkxMzkyMw.GOB80O.Gerw2oxlkQLpJAr3IDdXNzAdPIt8iUfrrkrjV0";
const GROQ_KEY = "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";
const CLIENT_ID = "1492078843626913923";
const LOG_CHANNEL_ID = ""; // Left empty as requested

const client = new Client({ intents: [1] });
const rest = new REST({ version: '10' }).setToken(TOKEN);

// --- MEMORY ---
const activeChessGames = new Map();

// --- COMMAND DEFINITIONS ---
const commands = [
    { name: 'ping', description: 'Check latency' },
    { name: 'ask', description: 'Ask AI a question', options: [{ type: 3, name: 'prompt', description: 'Your question', required: true }] },
    {
        name: 'mute',
        description: 'Mute a user',
        default_member_permissions: '1099511627776',
        options: [
            { type: 6, name: 'user', description: 'Target user', required: true },
            { type: 4, name: 'minutes', description: 'Minutes', required: true },
            { type: 3, name: 'reason', description: 'Reason', required: false }
        ]
    },
    {
        name: 'ban',
        description: 'Ban a user',
        default_member_permissions: '4',
        options: [
            { type: 6, name: 'user', description: 'Target user', required: true },
            { type: 3, name: 'reason', description: 'Reason', required: false }
        ]
    },
    { name: 'purge', description: 'Clear messages', options: [{ type: 4, name: 'amount', description: '1-100', required: true }] },
    { name: 'userinfo', description: 'User details', options: [{ type: 6, name: 'user', description: 'Target', required: true }] },
    { 
        name: 'rps', 
        description: 'Rock Paper Scissors', 
        options: [{ 
            type: 3, name: 'choice', description: 'Pick one', required: true, 
            choices: [{name:'Rock', value:'rock'}, {name:'Paper', value:'paper'}, {name:'Scissors', value:'scissors'}] 
        }] 
    },
    { name: '8ball', description: 'Magic 8-ball', options: [{ type: 3, name: 'question', description: 'Ask away', required: true }] },
    { name: 'roulette', description: 'Russian Roulette (Timeout risk)' },
    {
        name: 'chess',
        description: 'Play Chess',
        options: [
            { type: 1, name: 'challenge', description: 'Challenge someone', options: [{ type: 6, name: 'opponent', description: 'Target', required: true }] },
            { type: 1, name: 'move', description: 'Make a move', options: [{ type: 3, name: 'from', description: 'e2', required: true }, { type: 3, name: 'to', description: 'e4', required: true }] },
            { type: 1, name: 'resign', description: 'Give up' }
        ]
    }
];

(async () => {
    try {
        await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
        console.log('Commands synchronized.');
    } catch (e) { console.error(e); }
})();

client.on('ready', () => console.log(`Logged in as ${client.user.tag}`));

// --- INTERACTION HANDLER ---
client.on('interactionCreate', async (int) => {
    if (!int.isChatInputCommand()) return;

    if (int.commandName === 'ping') {
        return int.reply({ content: `📡 Latency: ${Date.now() - int.createdTimestamp}ms`, ephemeral: true });
    }

    if (int.commandName === 'ask') {
        await int.deferReply({ ephemeral: true });
        const prompt = int.options.getString('prompt');
        try {
            const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
                method: "POST",
                headers: { "Authorization": `Bearer ${GROQ_KEY}`, "Content-Type": "application/json" },
                body: JSON.stringify({ model: "llama-3.1-8b-instant", messages: [{ role: "user", content: prompt }] })
            });
            const data = await res.json();
            const reply = data.choices[0].message.content.substring(0, 1900);
            return int.editReply({ content: `### 👾 AI Response:\n${reply}` });
        } catch (e) { return int.editReply({ content: "⚠️ AI failed." }); }
    }

    if (int.commandName === 'mute' || int.commandName === 'ban') {
        const target = int.options.getUser('user');
        const reason = int.options.getString('reason') || "None provided.";
        const caseId = Date.now().toString(36).toUpperCase();

        const modEmbed = {
            flags: 32768,
            components: [{
                type: 17, accent_color: 1841069,
                components: [
                    { type: 10, content: `### 🛡️ Mod Action (Case #${caseId})` },
                    { type: 10, content: `• **Target:** <@${target.id}>\n• **Action:** ${int.commandName.toUpperCase()}\n• **Reason:** ${reason}` }
                ]
            }]
        };

        try {
            if (int.commandName === 'mute') {
                const ms = int.options.getInteger('minutes') * 60000;
                await int.guild.members.cache.get(target.id).timeout(ms, reason);
            } else {
                await int.guild.members.ban(target.id, { reason });
            }

            // Silent check for log channel
            if (LOG_CHANNEL_ID) {
                await client.channels.cache.get(LOG_CHANNEL_ID).send({ components: modEmbed.components });
            }

            return int.reply({ content: `✅ Processed Case #${caseId}`, ephemeral: true });
        } catch (e) { return int.reply({ content: "❌ Permission error.", ephemeral: true }); }
    }

    if (int.commandName === 'purge') {
        const amount = int.options.getInteger('amount');
        const deleted = await int.channel.bulkDelete(amount, true);
        return int.reply({ content: `🧹 Deleted ${deleted.size} messages.`, ephemeral: true });
    }

    if (int.commandName === 'userinfo') {
        const user = int.options.getUser('user');
        const member = await int.guild.members.fetch(user.id);
        return int.reply({ 
            content: `👤 **${user.username}**\nID: \`${user.id}\`\nCreated: <t:${Math.floor(user.createdTimestamp/1000)}:R>\nJoined: <t:${Math.floor(member.joinedTimestamp/1000)}:R>`, 
            ephemeral: true 
        });
    }

    if (int.commandName === 'rps') {
        const choices = ['rock', 'paper', 'scissors'];
        const bot = choices[Math.floor(Math.random() * 3)];
        const user = int.options.getString('choice');
        let res = user === bot ? "Tie!" : ( (user==='rock'&&bot==='scissors') || (user==='paper'&&bot==='rock') || (user==='scissors'&&bot==='paper') ? "You Win!" : "You Lose!");
        return int.reply({ content: `🎮 You: ${user} | Bot: ${bot}\n**Result: ${res}**`, ephemeral: true });
    }

    if (int.commandName === '8ball') {
        const answers = ["Yes", "No", "Maybe", "Ask later", "Highly likely", "Doubtful"];
        return int.reply({ content: `🎱 ${answers[Math.floor(Math.random()*answers.length)]}`, ephemeral: true });
    }

    if (int.commandName === 'roulette') {
        if (Math.floor(Math.random() * 6) === 0) {
            try {
                await int.guild.members.cache.get(int.user.id).timeout(60000, "Roulette Loss");
                return int.reply({ content: "🔫 **BANG!** See you in a minute." });
            } catch(e) { return int.reply({ content: "🔫 **BANG!** (I can't mute you though)." }); }
        }
        return int.reply({ content: "*Click.* You survived." });
    }

    if (int.commandName === 'chess') {
        const sub = int.options.getSubcommand();
        const cid = int.channelId;

        const render = async (game, msg) => {
            const url = `https://lichess1.org/export/fen.gif?fen=${encodeURIComponent(game.fen())}&color=${game.turn()==='w'?'white':'black'}`;
            return int.reply({ content: `${msg}\n${url}` });
        };

        if (sub === 'challenge') {
            if (activeChessGames.has(cid)) return int.reply({ content: "Game active.", ephemeral: true });
            const opp = int.options.getUser('opponent');
            const chess = new Chess();
            activeChessGames.set(cid, { white: int.user.id, black: opp.id, game: chess, strikes: 0 });
            return render(chess, `⚪ <@${int.user.id}> vs ⚫ <@${opp.id}>`);
        }

        const data = activeChessGames.get(cid);
        if (!data) return int.reply({ content: "No game.", ephemeral: true });

        if (sub === 'move') {
            const turnId = data.game.turn() === 'w' ? data.white : data.black;
            if (int.user.id !== turnId) return int.reply({ content: "Not your turn.", ephemeral: true });

            try {
                data.game.move({ from: int.options.getString('from'), to: int.options.getString('to'), promotion: 'q' });
                if (data.game.isCheckmate()) {
                    activeChessGames.delete(cid);
                    return render(data.game, "🏁 **Checkmate! Game Over.**");
                }
                return render(data.game, "Move accepted.");
            } catch (e) {
                data.strikes++;
                if (data.strikes >= 5) {
                    activeChessGames.delete(cid);
                    return int.reply({ content: "🚫 Disqualified for illegal moves." });
                }
                return int.reply({ content: `❌ Illegal. (${data.strikes}/5)`, ephemeral: true });
            }
        }

        if (sub === 'resign') {
            activeChessGames.delete(cid);
            return int.reply({ content: "🏳️ Game ended by resignation." });
        }
    }
});

client.login(TOKEN);
