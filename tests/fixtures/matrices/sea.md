# Sea

How does `SEA` transition across `idle`, `done`, `error`, and `destroyed` lifecycle states across valid builds, missing-entry builds, aborted builds, and disposal?

## Reading

- Each row matches the `SEA` lifecycle state (`from`) and the incoming build or disposal `event`.
- A blank condition cell imposes no restriction on that column; `|` matches any listed scalar value.
- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `destroyed` is terminal: after disposal, every operation keeps `SEA` in `destroyed`.

## Axes

| column  | part      | from                                                                                       |
| ------- | --------- | ------------------------------------------------------------------------------------------ |
| from    | condition | `SEA` lifecycle state before the event (`idle`, `done`, `error`, `destroyed`)              |
| event   | condition | Operation (`executeValid`, `executeInvalid`, `executeAborted`, `destroy`)                  |
| to      | outcome   | `SEA` lifecycle state after the event (`idle`, `done`, `error`, `destroyed`)               |
| outcome | outcome   | Operation result (`built`, `rejectedEntry`, `rejectedAbort`, `rejectedState`, `destroyed`) |

## Transitions

| id    | from                               | event                                            | to        | outcome       | why                                                                                             | state | today |
| ----- | ---------------------------------- | ------------------------------------------------ | --------- | ------------- | ----------------------------------------------------------------------------------------------- | ----- | ----- |
| sea-1 | idle \| done \| error              | executeValid                                     | done      | built         | Before disposal, executeValid completes the SEA build and moves status to done.                 | holds |       |
| sea-2 | idle \| done \| error              | executeInvalid                                   | error     | rejectedEntry | Before disposal, executeInvalid fails validation with an ENTRY error and moves status to error. | holds |       |
| sea-3 | idle \| done \| error              | executeAborted                                   | error     | rejectedAbort | Before disposal, executeAborted fails with an ABORT error and moves status to error.            | holds |       |
| sea-4 | idle \| done \| error \| destroyed | destroy                                          | destroyed | destroyed     | From any state, calling destroy tears down the emitter and leaves SEA in destroyed.             | holds |       |
| sea-5 | destroyed                          | executeValid \| executeInvalid \| executeAborted | destroyed | rejectedState | After disposal, any execute attempt rejects with a STATE error and remains destroyed.           | holds |       |
