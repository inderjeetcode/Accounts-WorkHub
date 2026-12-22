import { createId } from './schedulerHelper.ts';
import { getExtendedSchemaStatus, mutateDb, mutateExtendedDb, readDb } from '../../server/store.ts';
import { DEFAULT_TIMEZONE } from '../../server/dateUtils.ts';
import { generateDueCyclesAndMarkOverdue } from '../../server/responsibilities.ts';
import { buildTaskDeadlineReminders } from '../../server/taskTimeline.ts';

/**
 * Netlify Scheduled Function (runs daily at 18:35 UTC = 00:05 Asia/Kolkata).
 * Safely checks schema readiness read-only before running idempotent cycle generation,
 * overdue marking, and deduplicated deadline notifications.
 * Never drops, alters, or deletes existing production records.
 */
export default async function handler(): Promise<Response> {
  try {
    const schema = await getExtendedSchemaStatus();
    if (!schema.extensionTables) {
      return new Response(
        JSON.stringify({ ok: true, skipped: true, reason: 'Migration 003 not applied yet.' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const db = await readDb();
    const tz = db.settings.timezone || DEFAULT_TIMEZONE;

    const genRes = await mutateExtendedDb((ext) =>
      generateDueCyclesAndMarkOverdue({
        ext,
        users: db.users,
        existingNotifications: db.notifications,
        tz,
      })
    );

    const taskReminders = buildTaskDeadlineReminders({
      tasks: db.tasks,
      existingNotifications: db.notifications,
      tz,
      createId,
    });

    const allNotifs = [...genRes.generatedNotifications, ...taskReminders];
    if (allNotifs.length > 0) {
      await mutateDb((mDb) => {
        mDb.notifications.push(...allNotifs);
      });
    }

    return new Response(
      JSON.stringify({
        ok: true,
        createdCycles: genRes.createdCycles.length,
        markedOverdue: genRes.markedOverdueCount,
        notificationsCreated: allNotifs.length,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    console.error('[ResponsibilitiesScheduler] Error:', err instanceof Error ? err.message : 'Unknown error');
    return new Response(
      JSON.stringify({ ok: false, error: 'Scheduled cycle generation failed.' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}

export const config = {
  schedule: '35 18 * * *',
};
