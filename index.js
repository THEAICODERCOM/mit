require('dotenv').config();
const { 
    Client, 
    GatewayIntentBits, 
    Partials, 
    REST, 
    Routes, 
    SlashCommandBuilder, 
    PermissionFlagsBits,
    EmbedBuilder,
    MessageFlags
} = require('discord.js');
const backup = require('discord-backup');
const path = require('path');

// Initialize Discord Client
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.GuildMember, Partials.User, Partials.Channel],
});

// Set backup storage folder
backup.setStorageFolder(path.join(__dirname, 'backups/'));

// Slash Command Definitions
const commands = [
    new SlashCommandBuilder()
        .setName('backup')
        .setDescription('Create a backup of this server')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
    
    new SlashCommandBuilder()
        .setName('backup-use')
        .setDescription('Restore missing channels/roles (Owner Only)')
        .addStringOption(option => 
            option.setName('id')
                .setDescription('The ID of the backup to restore')
                .setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
    
    new SlashCommandBuilder()
        .setName('backups-available')
        .setDescription('List all available backup IDs')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
        .setName('backup-info')
        .setDescription('View the contents of a backup')
        .addStringOption(option => 
            option.setName('id')
                .setDescription('The ID of the backup to view')
                .setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
        .setName('set-permissions')
        .setDescription('Set a specific permission for a role across all channels')
        .addRoleOption(option => 
            option.setName('role')
                .setDescription('The role to grant permissions to')
                .setRequired(true))
        .addStringOption(option => 
            option.setName('permission')
                .setDescription('The permission to grant')
                .setRequired(true)
                .setAutocomplete(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
].map(command => command.toJSON());

// Register Slash Commands
async function registerCommands() {
    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    try {
        console.log('Started refreshing application (/) commands.');
        await rest.put(
            Routes.applicationCommands(process.env.CLIENT_ID),
            { body: commands },
        );
        console.log('Successfully reloaded application (/) commands.');
    } catch (error) {
        console.error(error);
    }
}

client.once('clientReady', () => {
    console.log(`Logged in as ${client.user.tag}!`);
    registerCommands();
});

// Interaction Handling
client.on('interactionCreate', async interaction => {
    if (interaction.isAutocomplete()) {
        const { commandName, options } = interaction;

        if (commandName === 'set-permissions') {
            const focusedValue = options.getFocused();
            const permissionsList = Object.keys(PermissionFlagsBits);
            const filtered = permissionsList
                .filter(choice => choice.toLowerCase().includes(focusedValue.toLowerCase()))
                .slice(0, 25);

            await interaction.respond(
                filtered.map(choice => ({ name: choice, value: choice })),
            );
        }
        return;
    }

    if (!interaction.isChatInputCommand()) return;

    const { commandName, options, guild, user } = interaction;

    if (commandName === 'backup') {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
        
        try {
            const backupData = await backup.create(guild, {
                jsonBeautify: true,
                saveImages: "base64"
            });
            
            const embed = new EmbedBuilder()
                .setTitle('✅ Backup Created')
                .setDescription(`Backup successful! Use the ID below to restore or preview.`)
                .addFields({ name: 'Backup ID', value: `\`${backupData.id}\`` })
                .setColor(0x00FF00)
                .setTimestamp();

            await interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error(error);
            await interaction.editReply('❌ Failed to create backup. Make sure the bot has enough permissions.');
        }
    }

    if (commandName === 'backup-use') {
        // Owner only check
        if (interaction.user.id !== guild.ownerId) {
            return interaction.reply({ content: '❌ Only the server owner can use this command!', flags: [MessageFlags.Ephemeral] });
        }

        const backupID = options.getString('id');
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

        backup.fetch(backupID).then(async (backupData) => {
            await interaction.editReply(`🔍 Analyzing backup \`${backupID}\`...`);

            // Smart Filter: Only keep channels that don't exist in the current guild
            const existingChannels = await guild.channels.fetch();
            const existingChannelNames = existingChannels.map(c => c.name.toLowerCase());
            
            // Filter 'others' (standalone text/voice channels)
            backupData.data.channels.others = backupData.data.channels.others.filter(c => 
                !existingChannelNames.includes(c.name.toLowerCase())
            );

            // Filter 'categories' and their children
            backupData.data.channels.categories = backupData.data.channels.categories.filter(cat => {
                const catExists = existingChannelNames.includes(cat.name.toLowerCase());
                
                // Always filter the children (channels inside the category)
                cat.children = cat.children.filter(child => 
                    !existingChannelNames.includes(child.name.toLowerCase())
                );

                if (catExists) {
                    // If category exists, only keep it in the list if it has new children to add
                    return cat.children.length > 0;
                }
                // If category doesn't exist, keep it and all its (filtered) children
                return true;
            });

            // Also filter roles to avoid duplicates
            const existingRoles = await guild.roles.fetch();
            const existingRoleNames = existingRoles.map(r => r.name.toLowerCase());
            backupData.data.roles = backupData.data.roles.filter(r => 
                !existingRoleNames.includes(r.name.toLowerCase()) && r.name !== '@everyone'
            );

            // Load the filtered data
            backup.load(backupData.data, guild, {
                clearGuildBeforeRestore: false,
                maxMessagesPerChannel: 0
            }).then(() => {
                interaction.editReply('✅ Smart restoration finished! Only missing channels and roles were recreated. No existing data was deleted.');
            }).catch((err) => {
                console.error(err);
                interaction.editReply('❌ An error occurred while recreating missing channels.');
            });

        }).catch((err) => {
            console.error(err);
            interaction.editReply({ content: `❌ No backup found for ID \`${backupID}\`` });
        });
    }

    if (commandName === 'backups-available') {
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

        try {
            const backups = await backup.list();
            if (backups.length === 0) {
                return interaction.editReply('❌ No backups found in storage.');
            }

            const embed = new EmbedBuilder()
                .setTitle('📂 Available Backups')
                .setDescription('List of all backup IDs stored on this bot.')
                .setColor(0x00AE86)
                .setTimestamp();

            // backup.list() returns an array of backup IDs
            const backupList = backups.map(id => `• \`${id}\``).join('\n');
            embed.addFields({ name: 'Backup IDs', value: backupList });

            await interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error(error);
            await interaction.editReply('❌ Failed to retrieve the list of backups.');
        }
    }

    if (commandName === 'backup-info') {
        const backupID = options.getString('id');
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

        backup.fetch(backupID).then(async (backupData) => {
            const embed = new EmbedBuilder()
                .setTitle(`📊 Backup Info: ${backupID}`)
                .setDescription(`Detailed contents of the server backup.`)
                .addFields(
                    { name: 'Server Name', value: backupData.data.name, inline: true },
                    { name: 'Backup Size', value: `${(backupData.size / 1024).toFixed(2)} KB`, inline: true },
                    { name: 'Created At', value: new Date(backupData.data.createdTimestamp).toLocaleString(), inline: false },
                    { name: 'Roles', value: `${backupData.data.roles.length}`, inline: true },
                    { name: 'Channels', value: `${backupData.data.channels.others.length + backupData.data.channels.categories.length}`, inline: true },
                    { name: 'Icons/Images', value: backupData.data.iconBase64 ? '✅ Included' : '❌ Not Included', inline: true }
                )
                .setColor(0x3498DB)
                .setTimestamp();

            await interaction.editReply({ embeds: [embed] });
        }).catch((err) => {
            console.error(err);
            interaction.editReply(`❌ No backup found for ID \`${backupID}\``);
        });
    }

    if (commandName === 'set-permissions') {
        const role = options.getRole('role');
        const permKey = options.getString('permission');
        
        if (!PermissionFlagsBits[permKey]) {
            return interaction.reply({ content: `❌ Invalid permission key: \`${permKey}\``, flags: [MessageFlags.Ephemeral] });
        }

        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

        try {
            const channels = await guild.channels.fetch();
            let successCount = 0;
            let failCount = 0;

            for (const [id, channel] of channels) {
                try {
                    // Update the channel permission for the role
                    // We use PermissionFlagsBits[permKey] to get the actual bitwise value
                    await channel.permissionOverwrites.edit(role, {
                        [permKey]: true
                    });
                    successCount++;
                } catch (err) {
                    failCount++;
                }
            }

            await interaction.editReply({
                content: `✅ Finished updating permissions!\n- **Role:** ${role.name}\n- **Permission:** \`${permKey}\`\n- **Success:** ${successCount} channels\n- **Failed:** ${failCount} channels (likely due to missing permissions)`
            });
        } catch (error) {
            console.error(error);
            await interaction.editReply('❌ An error occurred while fetching channels.');
        }
    }
});

// Welcome DM Event
client.on('guildMemberAdd', async member => {
    let inviteLink = process.env.WELCOME_INVITE_LINK || 'https://discord.gg/yourlink';
    
    try {
        // Try to find a channel to create an invite link from
        // Priority: System Channel > Rules Channel > First Text Channel
        const channel = member.guild.systemChannel || 
                        member.guild.rulesChannel || 
                        member.guild.channels.cache.find(c => c.type === 0 && c.permissionsFor(member.guild.members.me).has(PermissionFlagsBits.CreateInstantInvite));

        if (channel) {
            const invite = await channel.createInvite({
                maxAge: 0, // Permanent
                maxUses: 0, // Unlimited
                reason: `Welcome invite for ${member.user.tag}`
            });
            inviteLink = invite.url;
        }
    } catch (error) {
        console.error(`Could not create dynamic invite for ${member.guild.name}:`, error);
        // Fallback to .env link if dynamic creation fails
    }

    const welcomeMsg = `Hello ${member.user.username}! Welcome to **${member.guild.name}**! 🌟\n\nWe are so glad to have you here. Feel free to explore and make yourself at home.\n\nHere is a permanent invite link to our server: ${inviteLink}`;

    try {
        await member.send(welcomeMsg);
        console.log(`Sent welcome DM to ${member.user.tag} for guild ${member.guild.name}`);
    } catch (error) {
        console.error(`Could not send DM to ${member.user.tag}:`, error);
    }
});

// Check for environment variables
if (!process.env.DISCORD_TOKEN || process.env.DISCORD_TOKEN === 'your_bot_token_here') {
    console.error('❌ Error: DISCORD_TOKEN is not set in .env file!');
    process.exit(1);
}
if (!process.env.CLIENT_ID || process.env.CLIENT_ID === 'your_client_id_here') {
    console.error('❌ Error: CLIENT_ID is not set in .env file!');
    process.exit(1);
}

client.login(process.env.DISCORD_TOKEN);
