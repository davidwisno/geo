# Data corrections

Fixes to the upstream data, kept apart from it so they survive a fresh download
of the source database. Apply them with:

```sh
pnpm data:corrections
```

The script edits `countries.json`, `states.json` and `cities/*.json` in place.
It is safe to run more than once: a correction that is already in the data is
reported as "already applied" and skipped.

## Files

| File             | Changes            | A record is identified by          |
| ---------------- | ------------------ | ---------------------------------- |
| `countries.json` | `../countries.json` | `iso2`                             |
| `states.json`    | `../states.json`    | `countryCode` + `code`             |
| `cities.json`    | `../cities/<countryCode>.json` | `countryCode` + `stateCode` + `name` |

## Format

Each file has three lists, applied in this order: `remove`, `update`, `add`.
Use `note` on any entry to say why the correction exists.

```jsonc
{
  // Delete records. Give the identifying fields.
  "remove": [
    { "countryCode": "ID", "stateCode": "JK", "name": "Old Name", "note": "duplicate" }
  ],

  // Change fields of one existing record. `match` must find exactly one record.
  // `set` may change identifying fields too, for example to rename a city.
  "update": [
    {
      "match": { "iso2": "AX" },
      "set": { "name": "Åland Islands" },
      "note": "official spelling"
    }
  ],

  // Insert records, or replace the record with the same identifying fields.
  // Give every field the record type has.
  "add": [
    { "countryCode": "ID", "stateCode": "JK", "name": "New City", "note": "missing upstream" }
  ]
}
```

The script stops with an error, and writes nothing, when:

- an `update` matches no record (and its result isn't in the data either) or
  matches more than one;
- an `add` is missing a field, or has a field the record type doesn't have;
- a `remove` doesn't give all identifying fields.

A `remove` that finds nothing is not an error: the record is already gone.
