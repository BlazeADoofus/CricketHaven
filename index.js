import { Client, REST, Routes } from 'discord.js';

const TOKEN = "MTQ5MjA3ODg0MzYyNjkxMzkyMw.GOB80O.Gerw2oxlkQLpJAr3IDdXNzAdPIt8iUfrrkrjV0";
const GROQ_KEY = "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";
const CLIENT_ID = "1492078843626913923";

const client = new Client({ intents: [1] }); // Intent 1 = Guilds
const rest = new REST({ version: '10' }).setToken(TOKEN);

// --- COMMAND REGISTRATION ---
const commands = [
    { name: 'ping', description: 'V2 Latency Check' },
    { 
        name: 'ask', 
        description: 'AI Query V2 UI',
        options: [{ type: 3, name: 'prompt', description: 'Query', required: true }]
    }
];

(async () => {
    try {
        await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
        console.log('--- V2 ARCHITECTURE DEPLOYED ---');
    } catch (e) { console.error("Global Reg Error:", e); }
})();

client.on('ready', () => console.log(`🚀 CRICKETHAVEN ONLINE | V2 UI STABLE`));

client.on('interactionCreate', async (int) => {
    if (!int.isChatInputCommand()) return;

    // --- PING COMMAND ---
    if (int.commandName === 'ping') {
        const pingMs = Date.now() - int.createdTimestamp;
        
        await rest.post(Routes.interactionCallback(int.id, int.token), {
            body: {
                type: 4, 
                data: {
                    flags: 64, // Ephemeral (Hidden)
                    components: [{
                        type: 1, // MANDATORY: Action Row Wrapper
                        components: [{
                            type: 17, // The Container
                            accent_color: 1841069,
                            components: [
                                { type: 10, content: "📡 **V2 RAW OVERRIDE: Online**" },
                                { type: 14, divider: true },
                                { type: 10, content: `Latency: \`${pingMs}ms\`` }
                            ]
                        }]
                    }]
                }
            }
        });
        return;
    }

    // --- ASK COMMAND ---
    if (int.commandName === 'ask') {
        // Defer response to avoid timeout
        await int.deferReply({ ephemeral: true });

        const prompt = int.options.getString('prompt');
        let aiResponse = "";

        try {
            const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
                method: "POST",
                headers: { 
                    "Authorization": `Bearer ${GROQ_KEY}`, 
                    "Content-Type": "application/json" 
                },
                body: JSON.stringify({ 
                    model: "llama-3.1-8b-instant", 
                    messages: [{ role: "user", content: prompt }] 
                })
            });
            const data = await res.json();
            aiResponse = data.choices[0].message.content.substring(0, 1500);
        } catch (e) { 
            aiResponse = "⚠️ AI Response Generation Failed."; 
            console.error(e);
        }

        // UPDATE WITH V2 UI
        await rest.patch(Routes.webhookMessage(CLIENT_ID, int.token, '@original'), {
            body: {
                components: [{
                    type: 1, // WRAPPER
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
                }]
            }
        });
    }
});

client.login(TOKEN);

