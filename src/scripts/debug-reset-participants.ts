/**
 * Shows who /invitesstarted would notify for a reset. Read-only: it sends no messages and does not connect to Discord.
 *
 * Usage:
 *   pnpm exec ts-node -T -r tsconfig-paths/register src/scripts/debug-reset-participants.ts <reset_id>
 */
import { SupabaseRaidResetRepository } from "@/infrastructure/persistance/repositories/raid-reset/supabase-raid-reset.repository";
import { createServerComponentClient } from "@/supabase";

type SignUp = {
    details: { status?: string; role?: string } | null;
    member: { character: { name: string } };
};

async function findSignUps(resetId: string): Promise<SignUp[]> {
    const { data, error } = await createServerComponentClient()
        .from('ev_raid_participant')
        .select('details, member:ev_member!inner(character)')
        .eq('raid_id', resetId)
        .overrideTypes<SignUp[]>();
    if (error) {
        throw new Error(`Error fetching sign-ups: ${error.message}`);
    }
    return data;
}

async function main(resetId: string) {
    const repository = new SupabaseRaidResetRepository();

    const reset = await repository.findRaidReset(resetId);
    if (!reset) {
        throw new Error(`Reset ${resetId} not found`);
    }
    console.log(`\nReset: ${reset.name} | ${reset.raid_date} ${reset.time} -> ${reset.end_date} ${reset.end_time}`);

    const signUps = await findSignUps(resetId);
    const countByStatus: Record<string, number> = {};
    for (const { details } of signUps) {
        const status = details?.status ?? 'no status';
        countByStatus[status] = (countByStatus[status] ?? 0) + 1;
    }
    console.log(`Sign-ups: ${signUps.length}`, countByStatus);

    const participants = await repository.findParticipants(resetId);
    console.log(`\nfindParticipants (would be notified): ${participants.length}`);
    if (participants.length > 0) {
        console.table(participants);
    }

    const notifiedNames = new Set(participants.map(participant => participant.name));
    const missing = signUps
        .filter(signUp => signUp.details?.status === 'confirmed')
        .map(signUp => signUp.member.character.name)
        .filter(name => !notifiedNames.has(name));
    console.log(`\nConfirmed characters that findParticipants does not return: ${missing.length}`, missing);
}

const resetId = process.argv[2]?.trim();
if (!resetId) {
    console.error('Usage: debug-reset-participants.ts <reset_id>');
    process.exitCode = 1;
} else {
    main(resetId).catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}
