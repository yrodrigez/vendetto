/**
 * Runs InsertDiscordMembersUseCase for a single person, without starting the bot and without writing to the database.
 *
 * Usage:
 *   pnpm exec ts-node -T -r tsconfig-paths/register src/scripts/debug-insert-discord-members.ts <name>
 *
 * <name> is matched against the username, global name and server nickname.
 */
import { Events } from "discord.js";
import { type DiscordMembersRepositoryPort } from "@/application/ports/outbound/database/discord-members-repository.port";
import { type DiscordApiPort } from "@/application/ports/outbound/discord-api.port";
import { InsertDiscordMembersUseCase } from "@/application/usecases/discord/insert-discord-members.usecase";
import pool, { DatabaseClient } from "@/infrastructure/database/db";
import { DiscordApiAdapter, getDiscordClient } from "@/infrastructure/discord/discord-api.adapter";
import { DiscordMembersRepository } from "@/infrastructure/persistance/repositories/discord-members/discord-members.repository";
import { MembersRepository } from "@/infrastructure/persistance/repositories/members/members.repository";
import { UsersRepository } from "@/infrastructure/persistance/repositories/users/users.repository";

const GUILD_ID = '702280986993492088';

async function connectToDiscord() {
    const client = await getDiscordClient();
    if (!client.isReady()) {
        await new Promise<void>(resolve => client.once(Events.ClientReady, () => resolve()));
    }
    return client;
}

async function main(search: string) {
    const client = await connectToDiscord();
    try {
        // Members cached right after login vs. everyone who is really in the server.
        // Discord allows one full member fetch per guild every ~30s, so findAllMembers must be the only one here.
        const guild = await client.guilds.fetch(GUILD_ID);
        const cachedIds = new Set(guild.members.cache.keys());
        const allMembers = await new DiscordApiAdapter().findAllMembers(GUILD_ID);
        console.log(`\nMembers in cache: ${cachedIds.size} / members in server: ${allMembers.length}`);

        const targets = allMembers.filter(member =>
            [member.user.username, member.user.globalName, member.nickname]
                .some(name => name?.toLowerCase().includes(search.toLowerCase()))
        );
        if (targets.length === 0) {
            console.log(`Nobody in the server matches "${search}"`);
            return;
        }

        const db = new DatabaseClient();
        const discordMembersRepository = new DiscordMembersRepository(db);
        const usersRepository = new UsersRepository(db);
        const membersRepository = new MembersRepository(db);

        const targetIds = targets.map(member => member.id);
        const discordMemberRows = await discordMembersRepository.findAllByUserIds(targetIds);
        const oauthLinks = await usersRepository.findAllByDiscordIds(targetIds);
        const selectedCharacters = await membersRepository.findAllSelectedCharacters();

        for (const member of targets) {
            const words = [member.user.username, member.user.globalName, member.nickname]
                .flatMap(name => name?.toLowerCase().split(/[^\p{L}\p{N}]+/u) ?? []);
            console.log('\n--- Person', {
                id: member.id,
                username: member.user.username,
                globalName: member.user.globalName,
                nickname: member.nickname,
                inCacheAfterLogin: cachedIds.has(member.id),
                linkedByOauth: oauthLinks.some(link => link.discordId === member.id),
                discordMembersMemberIds: discordMemberRows
                    .filter(row => row.discord_user_id === member.id)
                    .map(row => row.member_id),
                selectedCharactersByExactWord: selectedCharacters
                    .filter(character => character.name && words.includes(character.name.toLowerCase()))
                    .map(character => `${character.name} (${character.realmSlug}, id ${character.id})`),
            });
        }

        const discordApi = { findAllMembers: async () => targets } as unknown as DiscordApiPort;
        const dryRunRepository = {
            findAllByUserIds: (ids: string[]) => discordMembersRepository.findAllByUserIds(ids),
            insertMany: async (rows: unknown[]) => {
                console.log('[DRY RUN] Would insert:', rows);
                return [];
            },
        } as unknown as DiscordMembersRepositoryPort;

        console.log('\n--- Real use case, dry run');
        await new InsertDiscordMembersUseCase(discordApi, dryRunRepository, usersRepository, membersRepository)
            .execute({ guildId: GUILD_ID });
    } finally {
        await client.destroy();
    }
}

const search = process.argv.slice(2).join(' ').trim();
if (!search) {
    console.error('Usage: debug-insert-discord-members.ts <name>');
    process.exitCode = 1;
} else {
    main(search)
        .catch(error => {
            console.error(error);
            process.exitCode = 1;
        })
        .finally(() => pool.end());
}
