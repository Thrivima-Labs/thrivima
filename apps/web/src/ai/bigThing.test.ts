import { describe, expect, it } from "vitest";
import { asksForBigThing } from "./bigThing";
import { jobSize } from "./coins";

/** Asked for from an empty design. Big: priced as a thing of many parts. */
const BIG: Record<string, string[]> = {
  en: ["build me a Porsche car", "build me a Porsche", "I want to build a robot", "make a car for my son", "make for me a car", "robot arm", "a house with a red roof", "a big ship", "draw a BMW", "a castle", "a chess set", "an engine block", "Build a car.", "a robot and a phone holder for my car", "a small box, a car and a house", "Can you make a helicopter for me?", "a model of a Porsche car", "car", "design an electric motor", "a sewing machine", "robot like wall-e", "Make a big ship like the titanic", "mahindra thar", "taj mahal"],
  es: ["hazme un coche", "un robot", "para mi hijo un coche", "una casa con jardín", "un avión grande", "un avion"],
  hi: ["एक कार बनाओ", "मेरे बेटे के लिए एक रोबोट बनाओ", "एक बड़ा घर", "पोर्श कार बनाओ"],
  ml: ["ഒരു കാർ ഉണ്ടാക്കൂ", "ഒരു കാര്\u200d വേണം", "ഒരു റോബോട്ട് ഉണ്ടാക്കൂ", "ഒരു വലിയ വീട്", "പോർഷെ കാർ"],
  ru: ["сделай машину", "сделай робота", "большой дом", "самолёт"],
  ja: ["ロボットを作って", "車を作って", "大きな家"],
  zh: ["做一辆汽车", "给我做一个机器人", "一座房子", "给我做一辆汽车"],
};

/** Small or simple: priced as any new design. */
const NOT_BIG: Record<string, string[]> = {
  en: ["build a toy car", "a small toy car with wheels", "toy racing car", "a simple little house", "mini robot", "a phone holder for my car", "a phone holder for my old red car", "a key ring shaped like a car", "a car-shaped key ring", "a cookie cutter in the shape of a car", "a coat hook for my boat", "a car key hook", "a car phone holder", "an engine mount", "a motor bracket for a 775", "a house number sign", "a keyboard stand", "a drone landing gear foot", "a robot keychain", "a cup holder that fits in my car", "a bike light mount", "a handle for the washing machine", "the door handle of my car", "a train ticket holder", "a card holder", "a scarf hook", "a box with a lid", "a carpet clip", "something that looks like a robot", "a name plate for my bus", "stand to display my rc car", "tiny desktop model of a bicycle, 8cm long", "clip to hold a bike light on the handlebar", "bike ki chaabi ka keychain"],
  es: ["un coche de juguete", "un cochecito", "un soporte de móvil para mi coche", "un llavero con forma de coche", "un gancho para la casa", "un pequeño robot", "una caja con tapa", "soporte para la moto"],
  hi: ["खिलौना कार", "छोटी सी कार", "कार के लिए फोन होल्डर", "कार जैसी चाबी का छल्ला", "घर के लिए हुक", "ढक्कन वाला डिब्बा", "मेरी बाइक के लिए स्टैंड"],
  ml: ["ഒരു കളിപ്പാട്ട കാർ", "ചെറിയ കാർ", "കാറിനുള്ള ഫോൺ ഹോൾഡർ", "കാർ പോലെയുള്ള കീചെയിൻ", "കാർഡ് വെക്കാനുള്ള പെട്ടി", "വീടിനുള്ള നമ്പർ പ്ലേറ്റ്", "ഒരു കളിക്കാരൻ", "അടപ്പുള്ള പെട്ടി", "കാർ ഫോൺ ഹോൾഡർ"],
  ru: ["игрушечную машину", "держатель телефона для машины", "брелок в форме машины", "крючок для дома", "простой робот", "коробка с крышкой", "маленький домик"],
  ja: ["おもちゃの車", "車のスマホホルダー", "車の形のキーホルダー", "小さなロボット", "ふた付きの箱", "家族の写真立て"],
  zh: ["玩具汽车", "汽车手机支架", "汽车形状的钥匙扣", "给我的汽车做一个手机支架", "小机器人", "带盖子的盒子"],
};

describe("asksForBigThing", () => {
  for (const [lang, all] of Object.entries(BIG)) it(`${lang}: knows a big thing`, () => expect(all.filter((t) => !asksForBigThing(t))).toEqual([]));
  for (const [lang, all] of Object.entries(NOT_BIG)) it(`${lang}: does not take a small thing for one`, () => expect(all.filter((t) => asksForBigThing(t))).toEqual([]));

  it("sets the price: a car is large, a toy car and a holder for a car are a new design like any other", () => {
    expect(jobSize("build me a Porsche car", { empty: true })).toBe("large");
    expect(jobSize("build a toy car", { empty: true })).toBe("medium");
    expect(jobSize("a phone holder for my car", { empty: true })).toBe("medium");
    // Many parts asked for one by one are still a big job.
    expect(jobSize("a toy car with four wheels, two doors, a spoiler, lights, seats, a steering wheel and an engine", { empty: true })).toBe("large");
  });

  it("still knows a toy car is built of several parts, and that a holder for a car is not", () => {
    for (const t of ["build a toy car", "a small robot", "un coche de juguete", "खिलौना कार", "ഒരു കളിപ്പാട്ട കാർ", "おもちゃの車", "玩具汽车", "a racing car"]) expect(asksForBigThing(t, { toys: true }), t).toBe(true);
    for (const t of ["a phone holder for my car", "a car key hook", "a small box"]) expect(asksForBigThing(t, { toys: true }), t).toBe(false);
  });

  it("is quick enough to run at every letter typed, whatever is pasted", () => {
    const long = "a small red car for my old house with a robot like the ".repeat(400);
    const t0 = performance.now();
    asksForBigThing(long);
    asksForBigThing("a ".repeat(10_000) + "toy " + "word ".repeat(5_000));
    expect(performance.now() - t0).toBeLessThan(400);
  });
});
