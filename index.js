import { Client, REST, Routes } from 'discord.js';
import express from 'express';

// --- STEP A: THE RENDER "ERROR 1" FIX ---
const app = express();
app.get('/', (req, res) => res.send('CricketCave Bot is Active!'));
app.listen(process.env.PORT || 10000);

// --- YOUR CREDENTIALS ---
const TOKEN = "MTQ5MjA3ODg0MzYyNjkxMzkyMw.GOB80O.Gerw2oxlkQLpJAr3IDdXNzAdPIt8iUfrrkrjV0";
const GROQ_KEY = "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";
const CLIENT_ID = "1492078843626913923";

const client = new Client({ intents: [1] });
const rest = new REST({ version: '10' }).setToken(TOKEN);

// --- COMMAND DEFINITIONS ---
const commands = [
    { name: 'ping', description: 'V2 Latency Check' },
    { 
        name: 'ask', 
        description: 'AI Query V2 UI',
        options: [{ type: 3, name: 'prompt', description: 'Query', required: true }]
    },
    {
        name: 'mute',
        description: 'Mute a user',
        options: [
            { type: 6, name: 'user', description: 'The user to mute', required: true },
            { type: 4, name: 'minutes', description: 'Duration in minutes', required: true },
            { type: 3, name: 'reason', description: 'Reason for mute', required: false }
        ]
    },
    {
        name: 'ban',
        description: 'Ban a user',
        options: [
            { type: 6, name: 'user', description: 'The user to ban', required: true },
            { type: 3, name: 'reason', description: 'Reason for ban', required: false }
        ]
    }
];

(async () => {
    try {
        await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
        console.log('--- V2 ARCHITECTURE DEPLOYED ---');
    } catch (e) { console.error(e); }
})();

client.on('ready', () => console.log(`🚀 CRICKETHAVEN ONLINE | V2 UI STABLE`));

// HELPER: The EXACT CricketCave Moderation V2 UI
const buildModUI = (targetId, action, durationStr, modId, reason, caseId) => {
    return {
        flags: 32768,
        components: [
            {
                type: 17, 
                accent_color: 1841069,
                components: [
                    { type: 10, content: `### 🛡️ CricketCave Moderation (Case #${caseId})` },
                    { type: 14, divider: true },
                    { type: 10, content: `• **Punished:** <@${targetId}>\n• **Action:** ${action}\n• **Duration:** ${durationStr}\n• **Moderator:** <@${modId}>\n• **Reason:** ${reason}` },
                    { type: 14, divider: true },
                    { type: 10, content: "*If you wish to appeal, please create a ticket!*" }
                ]
            }
        ]
    };
};

client.on('interactionCreate', async (int) => {
    if (!int.isChatInputCommand()) return;

    // --- PING COMMAND ---
    if (int.commandName === 'ping') {
        const pingMs = Date.now() - int.createdTimestamp;
        await rest.post(Routes.interactionCallback(int.id, int.token), {
            body: {
                type: 4, 
                data: {
                    flags: 32768, 
                    components: [{
                        type: 17,
                        accent_color: 1841069,
                        components: [
                            { type: 10, content: "📡 **V2 RAW OVERRIDE: Online**" },
                            { type: 14, divider: true },
                            { type: 10, content: `Latency: \`${pingMs}ms\`` }
                        ]
                    }]
                }
            }
        });
        return;
    }

    // --- ASK COMMAND ---
    if (int.commandName === 'ask') {
        await rest.post(Routes.interactionCallback(int.id, int.token), {
            body: { type: 5, data: { flags: 32768 } }
        });

        const prompt = int.options.getString('prompt');
        let aiResponse = "";

        try {
            const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
                method: "POST",
                headers: { "Authorization": `Bearer ${GROQ_KEY}`, "Content-Type": "application/json" },
                body: JSON.stringify({ model: "llama-3.1-8b-instant", messages: [{ role: "user", content: prompt }] })
            });
            const data = await res.json();
            aiResponse = data.choices[0].message.content.substring(0, 1500);
        } catch (e) { aiResponse = "⚠️ AI Response Generation Failed."; }

        await rest.patch(Routes.webhookMessage(CLIENT_ID, int.token, '@original'), {
            body: {
                flags: 32768,
                components: [{
                    type: 17, 
                    accent_color: 1841069,
                    components: [
                        { type: 10, content: "### 👾 AI RESPONSE:" },
                        { type: 14, divider: true },
                        { type: 10, content: aiResponse },
                        { type: 14, divider: true },
                        { type: 10, content: "*Generated via V2 UI Engine*" }
                    ]
                }]
            }
        });
        return;
    }

    // --- MODERATION LOGIC (MUTE & BAN) ---
    const target = int.options.getUser('user');
    const reason = int.options.getString('reason') || "No reason provided.";
    const caseId = Date.now().toString(36).toUpperCase(); 

    if (int.commandName === 'mute') {
        const minutes = int.options.getInteger('minutes');
        const payload = buildModUI(target.id, "Mute", `${minutes}m`, int.user.id, reason, caseId);

        try {
            const dm = await rest.post(Routes.userChannels(), { body: { recipient_id: target.id } });
            await rest.post(Routes.channelMessages(dm.id), { body: payload });
            
            const timeoutDate = new Date(Date.now() + minutes * 60000).toISOString();
            await rest.patch(Routes.guildMember(int.guildId, target.id), { body: { communication_disabled_until: timeoutDate } });
            
            await rest.post(Routes.interactionCallback(int.id, int.token), { body: { type: 4, data: payload } });
        } catch (e) { console.error(e); }
    }

    if (int.commandName === 'ban') {
        const payload = buildModUI(target.id, "Ban", "Permanent", int.user.id, reason, caseId);

        try {
            const dm = await rest.post(Routes.userChannels(), { body: { recipient_id: target.id } });
            await rest.post(Routes.channelMessages(dm.id), { body: payload });
            
            await rest.put(Routes.guildBan(int.guildId, target.id), { body: { reason: `Case #${caseId}` } });
            await rest.post(Routes.interactionCallback(int.id, int.token), { body: { type: 4, data: payload } });
        } catch (e) { console.error(e); }
    }
});

client.login(TOKEN);
