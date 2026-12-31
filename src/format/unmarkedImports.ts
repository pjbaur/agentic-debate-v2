import type { StoredEvent } from '../store/sqlite.js';

/**
 * Every debate that `recordings/` held on `main` up to 55874f0, the commit from which an
 * import marks its copy: its id, and when the original was started. The list is
 * closed. A later recording never belongs here, because its imports carry the mark,
 * and an entry stays when its file is replaced, because the copies stay too.
 */
const RECORDED_BEFORE_THE_MARK: ReadonlyMap<string, string> = new Map([
  ['ac52d7dd-96af-4830-ac21-7f3e65044b44', '2026-12-28T09:04:16.507Z'],
  ['5e908f41-27b0-47e5-a5a7-612c2ff21923', '2026-12-28T09:04:16.449Z'],
  ['55eea7e5-9263-4181-bd9c-e9dd059e3b59', '2026-12-28T09:04:16.714Z'],
  ['83c4dfa8-0d44-4ab7-888c-114f877e21f4', '2026-12-28T09:04:16.561Z'],
  ['2380be25-0194-40f8-af3b-8c1db3350759', '2026-12-28T09:04:16.669Z'],
  ['9b494817-b8d0-49e1-8cf2-a566dda16bb5', '2026-12-28T09:04:16.615Z'],
  ['ed2300ff-4472-4037-9e5e-bc011d1042bf', '2026-12-28T09:04:16.766Z'],
  ['2b909834-eefc-4ad8-adb3-bf043a654275', '2026-12-28T10:11:34.146Z'],
  ['35845b14-ac90-421d-b81b-3521213455e0', '2026-12-28T10:19:32.432Z'],
  ['53ac6e1f-dc32-4457-9ef9-b5104f2aa2dd', '2026-12-28T10:23:29.424Z'],
  ['fc5b7b68-c74e-4aa3-ba51-5e6acfb3fd28', '2026-12-28T10:40:42.668Z'],
  ['c10afd1f-7377-4b43-bb73-584db704a346', '2026-12-28T10:44:49.038Z'],
  ['004c0ef6-7ef1-4aca-8075-820b2e5fd79c', '2026-12-28T10:34:41.223Z'],
  ['bfb07e33-4a5a-45f9-b696-0fb9d673fadc', '2026-12-28T11:03:32.895Z'],
  ['f6a0b4d3-831e-4474-b722-09076e83a3cc', '2026-12-28T11:00:02.368Z'],
  ['383af0e5-47b6-406f-be45-eaec54d5d13a', '2026-12-28T11:12:51.209Z'],
  ['43c13558-4a98-4bf0-a11c-6a206edc10ef', '2026-12-28T11:16:34.400Z'],
]);

/**
 * An import from before the mark. The copy keeps the id of the recording, a random
 * UUID, but its events are stamped when they are copied. So the same id with another
 * start is a copy, and with the same start it is the original, in the database it was
 * recorded in, which counts.
 */
export function isUnmarkedImport(events: readonly StoredEvent[]): boolean {
  const first = events[0];
  const recordedAt = first && RECORDED_BEFORE_THE_MARK.get(first.debate_id);
  return recordedAt !== undefined && first!.created_at !== recordedAt;
}
