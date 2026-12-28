import { describe, expect, it } from "vitest";
import { assemblyData } from "../assembly";
import { bomRequest } from "../bomRows";
import { DEFAULT_SIM_CONFIG } from "../sim";
import type { Document, Op, PartStudio } from "../types";
import { compileAssemblyToUsd, extractSimReadyRefs } from "../usdExport";
import { cotsTools, findCotsTab, lookupDatasheet, recommendDatasheets, type CotsFetchResponse, type CotsToolHost } from "./index";

function makeDoc(): Document {
  return {
    id: "doc1",
    name: "Robot Enclosure",
    tabs: {
      ps1: { id: "ps1", name: "Base Plate", order: "a", kind: { type: "part_studio", variables: {}, features: {} } },
      asm1: { id: "asm1", name: "Main Assembly", order: "b", kind: { type: "assembly", collections: {} } },
    },
  };
}

function fakeFetch(partId: string): CotsFetchResponse {
  if (partId === "raspberry_pi_pico_h") {
    return {
      hash: `sha_${partId}`,
      name: `${partId}.step`,
      size: 64000,
      cached: true,
      part: {
        id: partId,
        name: "Raspberry Pi Pico H",
        description: "Multi-body STEP with PCB, MCU, and USB header.",
        category: "electronics",
        family: "raspberry-pi",
        page_url: `https://www.step.parts/parts/${partId}`,
      },
      analysis: {
        file_name: `${partId}.step`,
        products: [
          { id: "p0", display_name: "PCB", kind: "part", solids: 1, shells: 0, faces: 6 },
          { id: "p1", display_name: "RP2040", kind: "part", solids: 1, shells: 0, faces: 6 },
          { id: "p2", display_name: "USB", kind: "part", solids: 1, shells: 0, faces: 6 },
        ],
        instances: [
          { path: "0", parent: null, product: "p0", name: "PCB" },
          { path: "1", parent: null, product: "p1", name: "RP2040" },
          { path: "2", parent: null, product: "p2", name: "USB" },
        ],
        leaves: [
          { path: "0", product: "p0", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
          { path: "1", product: "p1", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
          { path: "2", product: "p2", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
        ],
        summary: { parts: 3, solids: 3, faces: 18, bbox: [[0, 0, 0], [51, 21, 13]] },
      },
    };
  }
  return {
    hash: `sha_${partId}`,
    name: `${partId}.step`,
    size: 42000,
    cached: true,
    part: {
      id: partId,
      name: partId === "raspberry_pi_5" ? "Raspberry Pi 5" : "608ZZ ball bearing",
      description: partId === "raspberry_pi_5" ? "Raspberry Pi 5 single-board computer." : "Deep groove ball bearing, 608ZZ.",
      category: partId === "raspberry_pi_5" ? "electronics" : "bearing",
      family: partId === "raspberry_pi_5" ? "raspberry-pi" : "deep-groove-ball-bearing",
      page_url: `https://www.step.parts/parts/${partId}`,
    },
    analysis: {
      file_name: `${partId}.step`,
      products: [{ id: "p0", display_name: "Body", kind: "part", solids: 1, shells: 0, faces: 12 }],
      instances: [{ path: "0", parent: null, product: "p0", name: "Body" }],
      leaves: [{ path: "0", product: "p0", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
      summary: { parts: 1, solids: 1, faces: 12, bbox: [[0, 0, 0], [85, 56, 17]] },
    },
  };
}

describe("COTS engineering datasheets", () => {
  it("recommends bearings by bore, OD, radial load, and RPM requirements", () => {
    const hits = recommendDatasheets({
      category: "bearing",
      bore_mm: 8,
      max_od_mm: 24,
      min_radial_load_n: 3000,
      min_rpm: 20000,
    });
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0].id).toBe("bearing-608");
    expect(hits[0].tier1).toEqual({ family: "ball-bearing", config: "608" });
    expect(hits[0].stepPartsId).toBe("bearing_608zz");
  });

  it("filters motors by torque and voltage and returns exact mounting holes", () => {
    const hits = recommendDatasheets({ category: "motor", min_torque_nm: 0.5, voltage_v: 24 });
    expect(hits.map((d) => d.id)).toContain("motor-nema17-48");
    const ds = lookupDatasheet("Raspberry Pi 5");
    expect(ds?.id).toBe("sbc-raspberry-pi-5");
    expect(ds?.mounting?.holes_mm).toEqual([[3.5, 3.5], [61.5, 3.5], [61.5, 52.5], [3.5, 52.5]]);
  });
});

describe("COTS agent tools", () => {
  function setup() {
    let doc = makeDoc();
    let seq = 0;
    const applied: Op[] = [];
    const applyOp = (op: Op) => {
      if (op.op === "batch") {
        for (const inner of op.ops) applyOp(inner);
      } else if (op.op === "create_tab") {
        doc = { ...doc, tabs: { ...doc.tabs, [op.tab.id]: op.tab } };
      } else if (op.op === "add_feature") {
        const t = doc.tabs[op.tab];
        if (t?.kind.type === "part_studio") {
          const ps = t.kind as PartStudio & { type: "part_studio" };
          doc = { ...doc, tabs: { ...doc.tabs, [op.tab]: { ...t, kind: { ...ps, features: { ...ps.features, [op.feature.id]: op.feature } } } } };
        }
      } else if (op.op === "set_entry") {
        const t = doc.tabs[op.tab];
        if (t?.kind.type === "assembly" || t?.kind.type === "part_studio") {
          const c = ((t.kind as { collections?: Record<string, Record<string, unknown>> }).collections ?? {});
          const nextColl = { ...(c[op.collection] ?? {}), [op.id]: op.value };
          doc = { ...doc, tabs: { ...doc.tabs, [op.tab]: { ...t, kind: { ...t.kind, collections: { ...c, [op.collection]: nextColl } } } } };
        }
      }
    };
    const host: CotsToolHost = {
      doc: () => doc,
      currentTab: () => "asm1",
      newId: (p) => `${p}${++seq}`,
      between: (a) => (a ? `${a}1` : "m"),
      async apply(op) {
        applied.push(op);
        applyOp(op);
        return { ok: true };
      },
      async searchExternal({ q }) {
        return {
          catalog: { name: "step.parts", license: "MIT", part_count: 16847 },
          total: 1,
          items: [
            {
              id: q?.includes("608") ? "bearing_608zz" : "raspberry_pi_5",
              name: q?.includes("608") ? "608ZZ ball bearing" : "Raspberry Pi 5",
              category: q?.includes("608") ? "bearing" : "electronics",
              family: q?.includes("608") ? "deep-groove-ball-bearing" : "raspberry-pi",
              byte_size: 40000,
              png_url: "https://files.step.parts/preview/png/example.png",
            },
          ],
        };
      },
      async getExternalPart(partId) {
        return fakeFetch(partId).part!;
      },
      async inspectVendorUrl(url) {
        if (url.includes("blocked.example")) {
          return { url, vendor: "BlockedVendor", blocked: true, http_status: 403, reason: "anti-bot" };
        }
        return {
          url,
          vendor: "Robu.in",
          blocked: false,
          title: "NEMA 17 4.2 kg-cm Bipolar Stepper Motor",
          sku: "ROBU-12345",
          mpn: "17HS4401",
          price: 899,
          currency: "INR",
          availability: "InStock",
          specs: { "Shaft Diameter": "5 mm", Dimensions: "42 × 42 × 40 mm" },
          cad_urls: ["https://cdn.example.com/17hs4401.step"],
          datasheet_urls: ["https://robu.in/wp-content/uploads/17HS4401.pdf"],
        };
      },
      async fetchCots(req) {
        return fakeFetch(req.part_id ?? "custom_part");
      },
      async searchVendors({ q }) {
        return {
          query: q,
          region: "IN",
          currency: "INR",
          vendors_queried: ["robocraze", "sharvi"],
          total: 2,
          items: [
            {
              vendor: "Robocraze",
              vendor_id: "robocraze",
              title: "Raspberry Pi 5 4GB",
              sku: "raspberry-pi-5-4gb",
              price: 13455,
              currency: "INR",
              in_stock: true,
              url: "https://robocraze.com/products/raspberry-pi-5-4gb",
            },
            {
              vendor: "Sharvi Electronics",
              vendor_id: "sharvi",
              title: "NEMA 17 Mounting L Bracket",
              sku: "ST2101RO0272",
              price: 78.54,
              currency: "INR",
              in_stock: true,
              url: "https://sharvielectronics.com/product/nema-17-l-bracket/",
            },
          ],
        };
      },
      async searchSimReady(params) {
        return {
          catalog: { name: "NVIDIA SimReady Central", total_indexed: 2 },
          total: 1,
          page: 1,
          page_size: params.page_size ?? 10,
          oems: ["Franka Robotics", "Robotiq"],
          categories: ["robot", "gripper"],
          items: [
            {
              id: "franka-robotics/franka-research-3",
              name: "Franka Research 3",
              oem: "Franka Robotics",
              category: "robot",
              dataset: "franka-robotics/franka-research-3-simready",
              asset_path: "franka_research_3",
              commit: "deadbeef12345678",
              packaging_url: "https://huggingface.co/datasets/franka-robotics/franka-research-3-simready/resolve/deadbeef12345678/com.nvidia.simready.packaging.json",
              hf_url: "https://huggingface.co/datasets/franka-robotics/franka-research-3-simready",
            },
          ],
        };
      },
      async fetchSimReady(req) {
        return {
          hash: "sha256:simready_fr3",
          name: "franka_research_3.stl",
          size: 81920,
          cached: true,
          analysis: {
            file_name: "franka_research_3.stl",
            products: [{ id: "p0", display_name: "Franka Research 3", kind: "part", solids: 1, shells: 0, faces: 12 }],
            instances: [{ path: "0", parent: null, product: "p0", name: "Franka Research 3" }],
            leaves: [{ path: "0", product: "p0", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
            summary: { parts: 1, solids: 1, faces: 12, bbox: [[-150, -150, 0], [150, 150, 850]] },
            warnings: [],
          },
          simready: {
            asset_id: req.asset_id,
            package_id: "franka_research_3",
            oem: "Franka Robotics",
            category: "robot",
            license: "cc-by-4.0",
            permissive_cache_ok: true,
            hf_url: "https://huggingface.co/datasets/franka-robotics/franka-research-3-simready",
            usda_url: "https://huggingface.co/datasets/franka-robotics/franka-research-3-simready/resolve/deadbeef12345678/simready_usd/franka_research_3.usda",
            physics: {
              converter: "usd-core",
              up_axis: "Z",
              meters_per_unit: 1,
              triangles: 18000,
              total_mass_kg: 17.8,
              has_articulation: true,
              joints: [{ name: "fr3_joint1", kind: "PhysicsRevoluteJoint", axis: "Z", lower_limit: -166, upper_limit: 166 }],
            },
          },
        };
      },
    };
    const tools = Object.fromEntries(cotsTools(host).map((t) => [t.name, t]));
    return { tools, getDoc: () => doc, applied };
  }

  it("search_cots_parts returns both datasheets and live step.parts results", async () => {
    const { tools } = setup();
    const r = await tools.search_cots_parts.run({ query: "Raspberry Pi 5" });
    expect(r.ok).toBe(true);
    expect((r.datasheets as { id: string }[])[0].id).toBe("sbc-raspberry-pi-5");
    expect((r.step_catalog as { items: { part_id: string }[] }).items[0].part_id).toBe("raspberry_pi_5");
  });

  it("get_cots_datasheet merges datasheet engineering specs with step.parts metadata", async () => {
    const { tools } = setup();
    const r = await tools.get_cots_datasheet.run({ part_id: "raspberry_pi_5" });
    expect(r.ok).toBe(true);
    expect((r.datasheet as { id: string }).id).toBe("sbc-raspberry-pi-5");
    expect((r.step_catalog_part as { part_id: string }).part_id).toBe("raspberry_pi_5");
  });

  it("import_cots_part creates a BOM-tagged library tab once and reuses it on subsequent imports", async () => {
    const { tools, getDoc } = setup();
    const first = await tools.import_cots_part.run({ part_id: "raspberry_pi_5", position: [10, 20, 0] });
    expect(first.ok).toBe(true);
    expect((first.library_tab as { created: boolean }).created).toBe(true);
    expect((first.instances as { position_mm: number[] }[])[0].position_mm).toEqual([10, 20, 0]);
    expect(first.datasheet_mounting).toBeDefined();

    const libTab = findCotsTab(getDoc(), "step.parts:raspberry_pi_5");
    expect(libTab).toBeDefined();
    expect(libTab?.name).toBe("Raspberry Pi 5");

    // Second import of the same part_id reuses the exact same Component tab so BOM deduplicates!
    const second = await tools.import_cots_part.run({ part_id: "raspberry_pi_5", position: [120, 20, 0] });
    expect(second.ok).toBe(true);
    expect((second.library_tab as { created: boolean; reused: boolean; id: string }).created).toBe(false);
    expect((second.library_tab as { reused: boolean }).reused).toBe(true);
    expect((second.library_tab as { id: string }).id).toBe(libTab?.id);
  });

  it("import_cots_part supports importing directly into a Component tab", async () => {
    const { tools } = setup();
    const r = await tools.import_cots_part.run({ part_id: "bearing_608zz", target: "part_studio", tab: "Base Plate" });
    expect(r.ok).toBe(true);
    expect((r.part_studio as { id: string }).id).toBe("ps1");
    expect((r.bodies as string[]).length).toBe(1);
  });

  it("inspect_vendor_url extracts vendor specs, INR price, CAD links, and auto-matches datasheets/STEP", async () => {
    const { tools } = setup();
    const r = await tools.inspect_vendor_url.run({ url: "https://robu.in/product/nema17-17hs4401/" });
    expect(r.ok).toBe(true);
    expect(r.vendor).toBe("Robu.in");
    expect(r.price).toBe(899);
    expect(r.currency).toBe("INR");
    const matches = r.cad_matches as {
      direct_vendor_cad?: { cad_url: string }[];
      datasheets?: { id: string }[];
    };
    expect(matches.direct_vendor_cad?.[0].cad_url).toBe("https://cdn.example.com/17hs4401.step");
    expect(matches.datasheets?.[0].id).toBe("motor-nema17-40");

    // Blocked vendor returns graceful guidance without erroring
    const blocked = await tools.inspect_vendor_url.run({ url: "https://blocked.example/part" });
    expect(blocked.ok).toBe(true);
    expect(blocked.blocked).toBe(true);
  });

  it("import_cots_part stamps vendor, SKU, unit_price, and vendor_url into library metadata for BOM", async () => {
    const { tools, getDoc } = setup();
    const r = await tools.import_cots_part.run({
      part_id: "raspberry_pi_5",
      vendor: "Robu.in",
      sku: "ROBU-RPI5-8G",
      unit_price: 8299,
      currency: "INR",
      vendor_url: "https://robu.in/product/raspberry-pi-5-8gb/",
    });
    expect(r.ok).toBe(true);
    expect(r.bom_metadata).toEqual({
      vendor: "Robu.in",
      part_number: "ROBU-RPI5-8G",
      cost: 8299,
      currency: "INR",
      vendor_url: "https://robu.in/product/raspberry-pi-5-8gb/",
    });
    const tab = findCotsTab(getDoc(), "step.parts:raspberry_pi_5");
    const cfg = (tab?.kind as { collections?: { library?: Record<string, Record<string, unknown>> } })?.collections?.library?.["cfg:"];
    expect(cfg?.vendor).toBe("Robu.in");
    expect(cfg?.part_number).toBe("ROBU-RPI5-8G");
    expect(cfg?.cost).toBe(8299);
  });

  it("search_india_vendors returns compact live INR offers paired with matched STEP models and price filter", async () => {
    const { tools } = setup();
    const r = await tools.search_india_vendors.run({ query: "Raspberry Pi 5", max_price_inr: 15000 });
    expect(r.ok).toBe(true);
    expect(r.currency).toBe("INR");
    const offers = r.offers as { vendor: string; price: number; sku?: string; url: string }[];
    expect(offers.length).toBe(2);
    expect(offers[0]).toMatchObject({
      vendor: "Robocraze",
      price: 13455,
      sku: "raspberry-pi-5-4gb",
      url: "https://robocraze.com/products/raspberry-pi-5-4gb",
    });
    expect((r.matched_step_models as { part_id: string }[])[0].part_id).toBe("raspberry_pi_5");
  });

  it("auto-rigid-groups multi-body COTS STEP imports and excludes secondary sub-bodies from the BOM", async () => {
    const { tools, getDoc } = setup();
    const r = await tools.import_cots_part.run({
      part_id: "raspberry_pi_pico_h",
      vendor: "Robocraze",
      sku: "PICO-H",
      unit_price: 512,
      currency: "INR",
      position: [10, 0, 5],
    });
    expect(r.ok).toBe(true);
    expect(r.sub_parts_per_copy).toBe(3);
    // Compact return: only the 1 primary instance is reported in instances, bound by an automatic rigid group.
    const reported = r.instances as { id: string; name: string }[];
    expect(reported).toHaveLength(1);
    const groups = r.rigid_groups as { id: string; name: string; primary_instance: string; member_count: number }[];
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ name: "Raspberry Pi Pico H", primary_instance: reported[0].id, member_count: 3 });

    // Verify all 3 sub-body instances are placed in the assembly and locked into the rigid group.
    const doc = getDoc();
    const asmColls = (doc.tabs.asm1.kind as { collections: Record<string, Record<string, Record<string, unknown>>> }).collections;
    const allInstIds = Object.keys(asmColls.instances);
    expect(allInstIds).toHaveLength(3);
    const groupEntry = asmColls.groups[groups[0].id] as { instances: string[]; suppressed: boolean };
    expect(groupEntry.instances).toEqual(allInstIds);
    expect(groupEntry.suppressed).toBe(false);

    // Verify bomRequest excludes the 2 secondary sub-bodies so the Pico H counts as Qty 1 in BOM!
    const req = bomRequest(doc, { assembly: "asm1", filter: "all" });
    expect(req).not.toBeNull();
    const exclusions = req!.options.exclusions as { key: string; reason: string }[];
    expect(exclusions).toHaveLength(2);
    expect(exclusions.every((e) => e.reason === "sub-body of COTS component")).toBe(true);
  });

  it("updates BOM procurement metadata when reusing an existing COTS tab with new vendor pricing", async () => {
    const { tools, getDoc } = setup();
    const first = await tools.import_cots_part.run({ part_id: "raspberry_pi_5" });
    expect(first.ok).toBe(true);
    const second = await tools.import_cots_part.run({
      part_id: "raspberry_pi_5",
      vendor: "Robocraze",
      sku: "RPI5-4G",
      unit_price: 13455,
      currency: "INR",
    });
    expect(second.ok).toBe(true);
    expect((second.library_tab as { reused: boolean }).reused).toBe(true);
    const tab = findCotsTab(getDoc(), "step.parts:raspberry_pi_5");
    const cfg = (tab?.kind as { collections?: { library?: Record<string, Record<string, unknown>> } })?.collections?.library?.["cfg:"];
    expect(cfg).toMatchObject({ vendor: "Robocraze", part_number: "RPI5-4G", cost: 13455, currency: "INR" });
  });

  it("search_simready_assets + import_simready_asset stamp native OpenUSD reference and export_usd preserves prepend references", async () => {
    const { tools, getDoc } = setup();
    const s = await tools.search_simready_assets.run({ query: "Franka" });
    expect(s.ok).toBe(true);
    expect((s.items as { asset_id: string }[])[0].asset_id).toBe("franka-robotics/franka-research-3");

    const imp = await tools.import_simready_asset.run({
      asset_id: "franka-robotics/franka-research-3",
      position: [100, 0, 0],
    });
    expect(imp.ok).toBe(true);
    const doc = getDoc();
    const tab = findCotsTab(doc, "simready:franka-robotics/franka-research-3");
    expect(tab).toBeDefined();
    const lib = (tab?.kind as { collections?: { library?: Record<string, unknown> } })?.collections?.library;
    expect(lib?.simready_usd_url).toBe(
      "https://huggingface.co/datasets/franka-robotics/franka-research-3-simready/resolve/deadbeef12345678/simready_usd/franka_research_3.usda",
    );

    const asmColls = (doc.tabs.asm1.kind as { collections: Record<string, Record<string, unknown>> }).collections;
    const asm = assemblyData(asmColls);
    const refs = extractSimReadyRefs(doc, asm);
    expect(Object.keys(refs)).toHaveLength(1);

    const usd = compileAssemblyToUsd(asm, new Map(), DEFAULT_SIM_CONFIG, [], [], {
      robotName: "Workcell",
      simreadyRefs: refs,
    });
    expect(usd.usda).toContain(
      "prepend references = @https://huggingface.co/datasets/franka-robotics/franka-research-3-simready/resolve/deadbeef12345678/simready_usd/franka_research_3.usda@",
    );
  });
});
