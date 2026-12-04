import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

export async function companionPrerequisiteError(uuid, fallback, relevant,
    status = process.env.MUSHROOM_EXPEDITION_STATUS) {
  if (!status || !isAbsolute(status)) return new Error(fallback);
  const events = await readFile(join(dirname(status), 'mushroom-violations.jsonl'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  for (const line of events.trimEnd().split('\n').reverse()) {
    if (!line) continue;
    let violation;
    try {
      violation = JSON.parse(line);
    } catch {
      // A monitor appending its next event may share this read.
      continue;
    }
    if (violation?.dog_uuid === uuid && relevant.includes(violation.id)) {
      return new Error('Companion prerequisite blocked by ' + violation.id
        + '. See mushroom-violations.jsonl at tick ' + violation.tick);
    }
  }
  return new Error(fallback);
}
