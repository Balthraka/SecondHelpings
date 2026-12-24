# Second Helpings usage (local D1, made-up data)

Measured from D1 `meta.rows_read` / `meta.rows_written` per request. Dataset: 5 households of up to 5 people; the measured household holds 299 active and 100 finished leftovers (a real household has a few dozen).

Free limits: 5,000,000 rows read and 100,000 rows written per day; 50 queries per request; 100 bound parameters per query.

| Route | Queries | Max params | Rows read | Rows written |
|---|---|---|---|---|
| GET /households (opening the app) | 4 | 2 | 18 | 0 |
| GET /households/:hid/leftovers (299 active) | 3 | 3 | 308 | 0 |
| GET /households/:hid/leftovers?done=1 (100 finished) | 3 | 3 | 108 | 0 |
| POST /households/:hid/leftovers | 4 | 11 | 311 | 3 |
| PUT leftover (edit) | 4 | 14 | 11 | 2 |
| PUT leftover (mark eaten, with purge) | 5 | 14 | 113 | 2 |
| DELETE leftover | 3 | 3 | 9 | 1 |
| POST /households (new) | 4 | 4 | 4 | 4 |
| PATCH /households/:hid (rename) | 3 | 3 | 9 | 1 |
| POST /households/:hid/invites | 3 | 5 | 15 | 2 |
| DELETE member (pending invitation) | 5 | 2 | 13 | 1 |
| GET /me | 2 | 2 | 3 | 0 |
| DELETE /me (alone in a household of 100 leftovers) | 7 | 2 | 429 | 105 |
