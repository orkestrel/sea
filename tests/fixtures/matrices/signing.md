# Signing

How does `buildSignCommand` validate Windows Authenticode certificate sources, timestamps, and digests, and select the resulting `signtool` flags?

## Reading

- Each row matches the normalized certificate `source`, optional `password`, `timestamp` URL class, and `digest` selection.
- A blank condition cell imposes no restriction on that column; `|` matches any listed scalar value.
- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.

## Axes

| column    | part      | from                                                                                            |
| --------- | --------- | ----------------------------------------------------------------------------------------------- |
| source    | condition | Certificate source presence (`neither`, `file`, `thumbprint`, `both`)                           |
| password  | condition | Certificate password presence (`absent`, `present`)                                             |
| timestamp | condition | Timestamp URL classification (`absent`, `http`, `https`, `invalid`)                             |
| digest    | condition | Requested digest algorithm (`default`, `sha1`, `sha256`, `sha384`, `sha512`, `unsupported`)     |
| verdict   | outcome   | Command validation result (`accepted`, `rejectedSource`, `rejectedTimestamp`, `rejectedDigest`) |
| authFlag  | outcome   | Certificate flag form emitted (`omitted`, `file`, `fileWithPassword`, `thumbprint`)             |
| timeFlag  | outcome   | Timestamp flag form emitted (`omitted`, `timestamped`)                                          |

## Rules

| id        | source             | password | timestamp               | digest                                        | verdict           | authFlag         | timeFlag    | why                                                                                            | state | today |
| --------- | ------------------ | -------- | ----------------------- | --------------------------------------------- | ----------------- | ---------------- | ----------- | ---------------------------------------------------------------------------------------------- | ----- | ----- |
| signing-1 | neither \| both    |          |                         |                                               | rejectedSource    | omitted          | omitted     | When source is neither or both, signing refuses because file and thumbprint are exclusive.     | holds |       |
| signing-2 | file \| thumbprint |          | invalid                 |                                               | rejectedTimestamp | omitted          | omitted     | When timestamp is invalid, signing refuses immediately before building arguments.              | holds |       |
| signing-3 | file \| thumbprint |          | absent \| http \| https | unsupported                                   | rejectedDigest    | omitted          | omitted     | When digest is unsupported and timestamp passes, signing refuses with a SIGN digest error.     | holds |       |
| signing-4 | file               | absent   | absent                  | default \| sha1 \| sha256 \| sha384 \| sha512 | accepted          | file             | omitted     | With file source, absent password, and absent timestamp, signing emits `/f` alone.             | holds |       |
| signing-5 | file               | present  | absent                  | default \| sha1 \| sha256 \| sha384 \| sha512 | accepted          | fileWithPassword | omitted     | With file source, present password, and absent timestamp, signing emits `/f` and `/p`.         | holds |       |
| signing-6 | file               | absent   | http \| https           | default \| sha1 \| sha256 \| sha384 \| sha512 | accepted          | file             | timestamped | With file source, absent password, and http/https timestamp, signing appends `/tr` and `/td`.  | holds |       |
| signing-7 | file               | present  | http \| https           | default \| sha1 \| sha256 \| sha384 \| sha512 | accepted          | fileWithPassword | timestamped | With file source, present password, and http/https timestamp, signing appends `/tr` and `/td`. | holds |       |
| signing-8 | thumbprint         |          | absent                  | default \| sha1 \| sha256 \| sha384 \| sha512 | accepted          | thumbprint       | omitted     | With thumbprint source and absent timestamp, signing emits `/sha1` alone.                      | holds |       |
| signing-9 | thumbprint         |          | http \| https           | default \| sha1 \| sha256 \| sha384 \| sha512 | accepted          | thumbprint       | timestamped | With thumbprint source and http/https timestamp, signing emits `/sha1`, `/tr`, and `/td`.      | holds |       |
