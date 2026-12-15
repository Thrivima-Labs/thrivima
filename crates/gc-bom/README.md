# gc-bom

This crate builds bills of materials from an assembly tree. It supports:

- structured, flattened, parts-only and top-level views
- a purchased/manufactured filter
- stable item numbers
- property and formula columns with a totals row
- quantity overrides and exclusions
- CSV, JSON and XLSX export
- BOM diffs

```rust
let bom = gc_bom::generate_from_input(&input, &options)?;   // or generate(&impl BomSource, &root, &options)
let csv = gc_bom::to_csv(&bom, &CsvOptions::default());
let xlsx: Vec<u8> = gc_bom::to_xlsx(&bom)?;                  // feature `xlsx` (default), native only
let changes = gc_bom::diff(&old_bom, &new_bom);
```

**Features and wasm.** The `xlsx` feature is on by default and uses `rust_xlsxwriter`. That dependency is declared for non-wasm targets only, so wasm builds never compile it. `gc-wasm` depends on this crate with `default-features = false`.

**`BomSource`.** The trait lets the document model feed the BOM directly, with no copying into `BomInput`:

- `children(&ItemRef)` returns an assembly's instances.
- `properties(&ItemRef)` returns an item's property map.

## Concepts

**Line identity.** A line's key is `source`, or `source@configuration` when the item is configured. Identical keys are merged into one line, and their quantities are summed.

**Properties.** Values are JSON scalars (booleans, numbers, strings). Well-known keys:

- `part_number`, `name`, `description`, `material`
- `mass` (kg), `cost`
- `vendor`, `finish`
- `purchased` (bool)

Any other key is a custom field. Configuration-specific entries (`"bolt@M6x20"`) override the base entry (`"bolt"`) one property at a time.

**Sub-assemblies.**

- A sub-assembly is expanded unless it is `purchased`. A purchased sub-assembly stays a single item.
- When a sub-assembly has no `mass` or `cost` of its own, those values are rolled up from its children.

**Views.**

| View | What it lists | Quantity |
|---|---|---|
| `structured` | The indented tree, items numbered `1`, `1.1`, `1.2`, `2` … | Per parent; `total_quantity` is the rolled-up count |
| `flattened` | Every component at any depth, sub-assemblies included | Total |
| `parts_only` | Parts only; sub-assemblies dissolved, purchased sub-assemblies kept as items | Total |
| `top_level` | Direct children of the root | Per root |

**Filter.** `all`, `purchased` or `manufactured`. In the structured view, an assembly stays in the list when any of its descendants matches the filter.

**Item numbers.** Pass the previous `item_numbers` map back in. Existing keys keep their numbers, and new keys get the next number after the highest one in their scope. Numbers are assigned before filtering, so they do not depend on the filter. Map keys:

- root scope: the line key
- children inside a sub-assembly (structured view): `"<assembly key> > <child key>"`

**Columns.** Each column is one of:

- a property key
- a built-in: `item`, `qty` (alias `quantity`), `total_qty`, `level`, `key`, `kind`
- a computed column with a `formula`

**Formulas.**

- Operators: `+ - * / ^` and parentheses.
- Functions: `round(x[, digits])`, `floor`, `ceil`, `abs`, `min(…)`, `max(…)`, `sum(…)`.
- Identifiers resolve, in order, to: built-ins, then earlier columns, then numeric properties.
- A missing value gives an empty cell (`null`).

**Totals.** Totals are summed over leaf lines (lines not expanded in the view), using total quantities, so per-parent rows still add up correctly.

- Plain property columns are per-unit values, so their total is quantity-weighted. The `cost` and `mass` columns therefore total to the assembly's total cost and mass.
- Formula columns (for example `qty * cost`) and `qty` are summed as they are.
- `item` and `level` are never totalled.

**Overrides and exclusions.**

- `quantity_overrides` maps a line key to a quantity per parent occurrence. Overridden lines carry `quantity_overridden: true`.
- `exclusions` (`{ key, reason }`) drop an item and its subtree. They are reported in `excluded` together with instance-level `exclude_from_bom` items. Suppressed instances are simply skipped.

## JSON: input (`BomInput`)

```jsonc
{
  "root": "cart",                                   // key into "assemblies"
  "assemblies": {
    "cart": {
      "properties": { "name": "Cart", "part_number": "A-1" },
      "instances": [
        { "id": "i1", "kind": "part", "source": "frame" },                       // kind defaults to "part"
        { "id": "i2", "kind": "assembly", "source": "wheel_assy" },
        { "id": "i3", "source": "bolt", "configuration": "M6x20", "quantity": 4 }, // quantity defaults to 1
        { "id": "i4", "source": "washer", "suppressed": true },
        { "id": "i5", "source": "grease", "exclude_from_bom": true }
      ]
    },
    "wheel_assy": { "properties": { "name": "Wheel assembly" }, "instances": [ … ] }
  },
  "parts": {
    "frame": { "name": "Frame", "part_number": "P-100", "material": "Steel", "mass": 2.5, "cost": 40 },
    "bolt": { "name": "Bolt", "purchased": true, "mass": 0.01, "cost": 0.15 },
    "bolt@M6x20": { "part_number": "ISO4017-M6x20" },
    "grease": { "name": "Grease", "lead_time": "2w" }
  }
}
```

## JSON: options (`BomOptions`; every field optional)

```jsonc
{
  "view": "structured",            // structured | flattened | parts_only | top_level
  "filter": "all",                 // all | purchased | manufactured
  "columns": [                     // default: item, part_number, name, description, qty, material, mass, cost
    { "key": "item" }, { "key": "name" }, { "key": "qty" },
    { "key": "ext_cost", "label": "Extended cost", "formula": "round(qty * cost, 2)" }
  ],
  "item_numbers": { "frame": 1, "wheel_assy": 2, "wheel_assy > wheel": 1 },
  "quantity_overrides": { "frame": 2 },
  "exclusions": [ { "key": "wheel", "reason": "customer supplied" } ]
}
```

## JSON: output (`Bom`)

```jsonc
{
  "view": "structured",
  "columns": [ { "key": "item", "label": "Item", "numeric": false },
               { "key": "ext_cost", "label": "Extended cost", "numeric": true } ],
  "lines": [
    { "key": "wheel_assy",               // source[@configuration]
      "path": "wheel_assy",              // unique in this BOM (key path in the structured view)
      "item": "2",                       // "2.2.1" for nested structured lines
      "level": 0,
      "kind": "assembly",                // part | assembly
      "quantity": 2,                     // per parent (structured/top_level) or total (flattened/parts_only)
      "total_quantity": 2,
      "purchased": false,
      "leaf": false,                     // false = expanded in this view (not counted in totals)
      "quantity_overridden": true,       // omitted when false
      "properties": { "name": "Wheel assembly", "mass": 1.34 },   // incl. roll-ups
      "cells": ["2", 52.0] }             // one per column; null = empty
  ],
  "totals": { "ext_cost": 75.8 },        // column key → total
  "item_numbers": { "frame": 1, "wheel_assy": 2, "wheel_assy > wheel": 1 },   // store and pass back next time
  "excluded": [ { "key": "grease", "name": "Grease", "reason": "excluded from BOM", "quantity": 2 } ],
  "warnings": []                          // unknown sub-assemblies, cycles
}
```

## JSON: diff (`BomDiff`)

Lines are matched by `path`.

```jsonc
{
  "added":   [ { "path": "caster", "key": "caster", "item": "4", "name": "Caster", "quantity": 1 } ],
  "removed": [ { "path": "wheel_assy/axle_assy/axle", "key": "axle", "item": "2.2.1", "name": "Axle", "quantity": 1 } ],
  "quantity_changed": [ { "path": "bolt@M6x20", "key": "bolt@M6x20", "item": "3", "name": "Bolt", "old": 4, "new": 5 } ],
  "property_changed": [ { "path": "frame", "key": "frame", "item": "1", "property": "cost", "old": 40, "new": 35 } ]
}
```

## CSV

The CSV follows RFC 4180:

- A field is quoted when it contains a comma, a quote, CR or LF. Quotes inside a field are doubled.
- Rows end with CRLF.
- The header row uses the column labels.
- Numbers are written with at most 10 decimals. Booleans are written as `Yes`/`No`.
- The totals row puts `Total` in the first non-total column.

`CsvOptions` (all optional):

```json
{ "utf8_bom": false, "totals": true, "indent": false }
```

`indent` indents names by level in the structured view.

## wasm entry points (`gc-wasm`)

| Function | Arguments | Returns |
|---|---|---|
| `bom_generate` | `input_json, options_json` (`""` for defaults) | `Bom` JSON or `{ "error": "..." }` |
| `bom_csv` | `bom_json, csv_options_json` | CSV string (`""` if the BOM JSON is invalid) |
| `bom_diff` | `old_bom_json, new_bom_json` | `BomDiff` JSON |

XLSX is native/server only: `rust_xlsxwriter` is not built for wasm.
