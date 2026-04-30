import { Client, GatewayIntentBits, Routes } from 'discord.js';
import { REST } from '@discordjs/rest';
import express from 'express';

// 1. KEEP-ALIVE SERVER (For Render)
const app = express();
app.get('/', (req, res) => res.send('Mud-Bot is Online!'));
app.listen(process.env.PORT || 3000);

// 2. BOT INITIALIZATION
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);

client.on('ready', () => {
    console.log(`✅ Logged in as ${client.user.tag} using Bun ${Bun.version}`);
});

client.on('interactionCreate', async (interaction) => {
    if (!interaction.isChatInputCommand()) return;

    if (interaction.commandName === 'ping') {
        try {
            await rest.post(Routes.interactionCallback(interaction.id, interaction.token), {
                body: {
                    type: 4, 
                    data: {
                        components: [
                            {
                                type: 1, // THE ACTION ROW WRAPPER
                                components: [
                                    {
                                        type: 17, // THE V2 CONTAINER
                                        accent_color: 1841069, // Your Blue
                                        components: [
                                            { type: 10, content: "### 📡 ENGINE: BUN v1.x" },
                                            { type: 14, divider: true },
                                            { type: 10, content: `Latency: **${client.ws.ping}ms**\nStatus: **Persistent on Render**` }
                                        ]
                                    }
                                ]
                            }
                        ]
                    }
                }
            });
        } catch (error) {
            console.error("API Error:", error);
        }
    }
});

client.login(process.env.DISCORD_TOKEN);
