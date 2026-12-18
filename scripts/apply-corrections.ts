// Applies src/geo-data/corrections/*.json to the data files in src/geo-data.
// Run with: pnpm data:corrections
// See src/geo-data/corrections/README.md for the correction format.

import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

type Rec = Record<string, string>;

interface Update {
  match: Rec;
  set: Rec;
}

interface Corrections {
  remove: Rec[];
  update: Update[];
  add: Rec[];
}

interface Dataset {
  name: "countries" | "states" | "cities";
  keys: string[];
  fields: string[];
}

const DATA_DIR = path.resolve(import.meta.dirname, "../src/geo-data");
const CORRECTIONS_DIR = path.join(DATA_DIR, "corrections");
const CITIES_DIR = path.join(DATA_DIR, "cities");

const DATASETS: Dataset[] = [
  {
    name: "countries",
    keys: ["iso2"],
    fields: ["iso2", "iso3", "name", "phoneCode", "capital", "currency", "emoji"],
  },
  { name: "states", keys: ["countryCode", "code"], fields: ["countryCode", "code", "name"] },
  {
    name: "cities",
    keys: ["countryCode", "stateCode", "name"],
    fields: ["countryCode", "stateCode", "name"],
  },
];

const errors: string[] = [];

function describe(rec: Rec): string {
  return JSON.stringify(rec);
}

function withoutNote(entry: Record<string, unknown>): Rec {
  const rest = { ...entry };
  delete rest.note;
  return rest as Rec;
}

function matches(rec: Rec, match: Rec): boolean {
  return Object.entries(match).every(([k, v]) => rec[k] === v);
}

function keyOf(rec: Rec, ds: Dataset): Rec {
  return Object.fromEntries(ds.keys.map((k) => [k, rec[k] as string]));
}

function sameRecord(a: Rec, b: Rec, ds: Dataset): boolean {
  return ds.fields.every((f) => a[f] === b[f]);
}

/** Checks that `rec` only uses known string fields, and has all of `required`. */
function checkFields(rec: Rec, ds: Dataset, required: string[], where: string): boolean {
  let ok = true;
  for (const [k, v] of Object.entries(rec)) {
    if (!ds.fields.includes(k)) {
      errors.push(`${where}: unknown field "${k}" in ${describe(rec)}`);
      ok = false;
    } else if (typeof v !== "string") {
      errors.push(`${where}: field "${k}" must be a string in ${describe(rec)}`);
      ok = false;
    }
  }
  for (const k of required) {
    if (!(k in rec)) {
      errors.push(`${where}: missing field "${k}" in ${describe(rec)}`);
      ok = false;
    }
  }
  return ok;
}

async function readJson<T>(file: string): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (err) {
    throw new Error(`Cannot read ${path.relative(process.cwd(), file)}: ${(err as Error).message}`, {
      cause: err,
    });
  }
}

async function loadCorrections(ds: Dataset): Promise<Corrections> {
  const raw = await readJson<Partial<Record<keyof Corrections, unknown>>>(
    path.join(CORRECTIONS_DIR, `${ds.name}.json`),
  );
  const list = (name: keyof Corrections) => {
    const value = raw[name] ?? [];
    if (!Array.isArray(value)) throw new Error(`corrections/${ds.name}.json: "${name}" must be a list`);
    return value as Record<string, unknown>[];
  };
  return {
    remove: list("remove").map(withoutNote),
    update: list("update").map((u) => ({ match: (u.match ?? {}) as Rec, set: (u.set ?? {}) as Rec })),
    add: list("add").map(withoutNote),
  };
}

async function loadCities(): Promise<Map<string, Rec[]>> {
  const byCountry = new Map<string, Rec[]>();
  for (const file of await readdir(CITIES_DIR)) {
    if (!file.endsWith(".json")) continue;
    byCountry.set(path.basename(file, ".json"), await readJson<Rec[]>(path.join(CITIES_DIR, file)));
  }
  return byCountry;
}

interface Result {
  applied: number;
  alreadyApplied: number;
  /** Records added or changed, to check their references afterwards. */
  touched: Rec[];
}

function applyCorrections(records: Rec[], corr: Corrections, ds: Dataset): Result {
  const result: Result = { applied: 0, alreadyApplied: 0, touched: [] };
  const where = (kind: string, i: number) => `corrections/${ds.name}.json ${kind}[${i}]`;

  corr.remove.forEach((entry, i) => {
    if (!checkFields(entry, ds, ds.keys, where("remove", i))) return;
    let removed = 0;
    for (let j = records.length - 1; j >= 0; j--) {
      if (matches(records[j]!, keyOf(entry, ds))) {
        records.splice(j, 1);
        removed++;
      }
    }
    if (removed > 0) result.applied++;
    else result.alreadyApplied++;
  });

  corr.update.forEach(({ match, set }, i) => {
    const w = where("update", i);
    if (Object.keys(match).length === 0) return errors.push(`${w}: "match" is empty`);
    if (Object.keys(set).length === 0) return errors.push(`${w}: "set" is empty`);
    if (!checkFields(match, ds, [], `${w} match`) || !checkFields(set, ds, [], `${w} set`)) return;

    const hits = records.filter((r) => matches(r, match));
    if (hits.length === 0) {
      // Already applied if the updated record is in the data.
      if (records.some((r) => matches(r, { ...match, ...set }))) result.alreadyApplied++;
      else errors.push(`${w}: no record matches ${describe(match)}`);
      return;
    }
    // Records with every field equal are indistinguishable (cities upstream have
    // such duplicates), so they are updated together.
    if (!hits.every((h) => sameRecord(h, hits[0]!, ds))) {
      return errors.push(`${w}: ${hits.length} different records match ${describe(match)}; add fields to "match"`);
    }
    if (matches(hits[0]!, set)) {
      result.alreadyApplied++;
      return;
    }
    for (const hit of hits) Object.assign(hit, set);
    result.applied++;
    result.touched.push(hits[0]!);
  });

  corr.add.forEach((entry, i) => {
    if (!checkFields(entry, ds, ds.fields, where("add", i))) return;
    const record = Object.fromEntries(ds.fields.map((f) => [f, entry[f] as string]));
    const sameKey = records.filter((r) => matches(r, keyOf(record, ds)));
    if (sameKey.length > 0 && sameKey.every((r) => sameRecord(r, record, ds))) {
      result.alreadyApplied++;
      return;
    }
    // Replace the records with this key, or append a new one.
    const first = sameKey.length > 0 ? records.indexOf(sameKey[0]!) : -1;
    for (const r of sameKey.slice(1)) records.splice(records.indexOf(r), 1);
    if (first >= 0) records[first] = record;
    else records.push(record);
    result.applied++;
    result.touched.push(record);
  });

  return result;
}

async function main(): Promise<void> {
  const countries = await readJson<Rec[]>(path.join(DATA_DIR, "countries.json"));
  const states = await readJson<Rec[]>(path.join(DATA_DIR, "states.json"));
  const citiesByCountry = await loadCities();
  const cities = [...citiesByCountry.values()].flat();

  const data = { countries, states, cities };
  const results = new Map<Dataset["name"], Result>();
  for (const ds of DATASETS) {
    results.set(ds.name, applyCorrections(data[ds.name], await loadCorrections(ds), ds));
  }

  // Added or changed states and cities must point at a country or state that exists.
  const countryCodes = new Set(countries.map((c) => c.iso2));
  const stateKeys = new Set(states.map((s) => `${s.countryCode}|${s.code}`));
  for (const s of results.get("states")!.touched) {
    if (!countryCodes.has(s.countryCode!)) errors.push(`state ${describe(s)}: unknown country "${s.countryCode}"`);
  }
  for (const c of results.get("cities")!.touched) {
    if (!countryCodes.has(c.countryCode!)) errors.push(`city ${describe(c)}: unknown country "${c.countryCode}"`);
    else if (!stateKeys.has(`${c.countryCode}|${c.stateCode}`)) {
      errors.push(`city ${describe(c)}: unknown state "${c.stateCode}" in ${c.countryCode}`);
    }
  }

  if (errors.length > 0) {
    console.error(`Nothing was written. Fix these corrections first:\n- ${errors.join("\n- ")}`);
    process.exitCode = 1;
    return;
  }

  // Write only the files whose content changed. Files keep the compact one-line format.
  const writes: [string, Rec[]][] = [
    [path.join(DATA_DIR, "countries.json"), countries],
    [path.join(DATA_DIR, "states.json"), states],
  ];
  const newCities = new Map<string, Rec[]>();
  for (const c of cities) {
    const list = newCities.get(c.countryCode!) ?? [];
    list.push(c);
    newCities.set(c.countryCode!, list);
  }
  for (const code of new Set([...citiesByCountry.keys(), ...newCities.keys()])) {
    writes.push([path.join(CITIES_DIR, `${code}.json`), newCities.get(code) ?? []]);
  }

  let written = 0;
  for (const [file, records] of writes) {
    const content = JSON.stringify(records);
    const before = await readFile(file, "utf8").catch(() => null);
    if (before !== null && JSON.stringify(JSON.parse(before)) === content) continue;
    await writeFile(file, content);
    written++;
  }

  for (const ds of DATASETS) {
    const r = results.get(ds.name)!;
    console.log(`${ds.name}: ${r.applied} applied, ${r.alreadyApplied} already applied`);
  }
  console.log(`${written} data file(s) written.`);
}

await main();
