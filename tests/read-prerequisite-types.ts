import type { LocalAction } from '../src/local-operation.js';
import type { ReadPrerequisiteState } from '../src/task/read-prerequisite.js';

const key = 'prerequisite';
const owner = 'work';
const read = { type: 'readEvidence', sourceOperationId: 'receipt', stream: 'stdout' } as const;

({ key, owner, status: 'waiting', retryAt: 20_000 } satisfies ReadPrerequisiteState);
({ key, status: 'ready', readyUntil: 60_000 } satisfies ReadPrerequisiteState);
// @ts-expect-error An active delay must state its due time.
({ key, owner, status: 'waiting' } satisfies ReadPrerequisiteState);
// @ts-expect-error Ready authorization must have an expiry.
({ key, status: 'ready' } satisfies ReadPrerequisiteState);

(read satisfies LocalAction);
({ ...read, cursor: null } satisfies LocalAction);
({ ...read, position: 'next' } satisfies LocalAction);
// @ts-expect-error Explicit cursors and host-selected positions are exclusive.
({ ...read, cursor: null, position: 'next' } satisfies LocalAction);
