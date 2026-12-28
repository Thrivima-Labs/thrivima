import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyCustomShowcaseScene,
  generateCustomSceneWithAi,
  getShowcaseBusState,
  inferBestSceneForModel,
  inferSceneFromPrompt,
  parseAiSceneJson,
  sanitizeSceneSpec,
  subscribeShowcaseBus,
} from "./customScene";
import { BUILT_IN_CUSTOM_SCENES } from "./showcaseStage";

describe("customScene", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("infers domain-apt scenes for vehicles, robotics, consumer electronics, and desk products", () => {
    const car = inferBestSceneForModel({ title: "Compact 4-Wheel RC Car", partNames: ["Chassis", "Wheel FL", "Spoiler"] });
    expect(car.groundKind).toBe("asphalt");
    expect(car.props).toBe("track");

    const robot = inferBestSceneForModel({ title: "Franka Research 3 Pick Cell", partNames: ["Robotiq Gripper", "Conveyor"] });
    expect(robot.groundKind).toBe("lab_tile");
    expect(robot.props).toBe("factory");

    const speaker = inferBestSceneForModel({ title: "Portable Bluetooth Speaker" });
    expect(speaker.groundKind).toBe("slate");
    expect(speaker.props).toBe("showroom");

    const lamp = inferBestSceneForModel({ title: "Minimalist Desk Lamp" });
    expect(lamp.groundKind).toBe("oak");
    expect(lamp.props).toBe("desk");
  });

  it("parses AI scene JSON safely and falls back on invalid enums or hex strings", () => {
    const parsed = parseAiSceneJson(
      '```json\n{"name":"Tokyo Rain Garage","sky_top":"#0d1321","sky_mid":"not-a-hex","sky_bottom":"#1d2d44","ground_kind":"asphalt","ground_color":"#262a32","props":"track","accent_color":"#22d3ee","lighting":"neon_night"}\n```',
      BUILT_IN_CUSTOM_SCENES[0],
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.name).toBe("Tokyo Rain Garage");
    expect(parsed!.skyTop).toBe("#0d1321");
    expect(parsed!.skyMid).toBe(BUILT_IN_CUSTOM_SCENES[0].skyMid);
    expect(parsed!.lighting).toBe("neon_night");
    expect(parsed!.accentColor).toBe("#22d3ee");
  });

  it("infers custom scenes from plain-English prompts when AI is offline", () => {
    const desert = inferSceneFromPrompt("Sunset desert sand dune track", BUILT_IN_CUSTOM_SCENES[0]);
    expect(desert.groundKind).toBe("asphalt");
    expect(desert.lighting).toBe("warm_sun");

    const gallery = inferSceneFromPrompt("Minimalist marble museum gallery", BUILT_IN_CUSTOM_SCENES[0]);
    expect(gallery.groundKind).toBe("marble");
    expect(gallery.props).toBe("showroom");
  });

  it("publishes custom scenes on the live bus and calls platform AI when available", async () => {
    const seen: string[] = [];
    const off = subscribeShowcaseBus((s) => seen.push(`${s.requestedMode}:${s.customScene.name}`));
    applyCustomShowcaseScene(sanitizeSceneSpec({ name: "My Garage", groundKind: "asphalt", props: "track" }));
    expect(getShowcaseBusState().requestedMode).toBe("custom");
    expect(seen).toContain("custom:My Garage");
    off();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("platform-models")) {
          return new Response(JSON.stringify({ models: [{ id: "pm_fast", default: true }] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    name: "Pit Lane Twilight",
                    description: "Low twilight sky over dark asphalt with glowing red curbs.",
                    skyTop: "#1a2238",
                    skyMid: "#394867",
                    skyBottom: "#9ba4b5",
                    groundKind: "asphalt",
                    groundColor: "#2d3138",
                    props: "track",
                    accentColor: "#ef4444",
                    lighting: "dramatic",
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }),
    );

    const res = await generateCustomSceneWithAi({ modelContext: { title: "RC Buggy" } });
    expect(res.source).toBe("ai");
    expect(res.spec.name).toBe("Pit Lane Twilight");
    expect(res.spec.props).toBe("track");
  });
});
