/**
 * Whether a request names a thing of many parts (a car, a robot, a house), so that it is priced as one. Read from the
 * words alone, in the interface's seven languages, because the price must show while the person types.
 *
 * Naming a car is not asking for one: "a toy car", "a phone holder for my car", "a key ring shaped like a car" and "a car
 * key hook" are small things, and pricing them as cars tells people with enough coins that they have too few. A wrong
 * guess is cheap: a job that turns out bigger stops at the price shown and asks.
 */

/** Words that are read whole. Their forms for "for/of a car" are other words in Malayalam and Russian, so they are left out. */
const NAMES = [
  // English
  "robots?|cars?|trucks?|lorry|lorries|bus|buses|jeeps?|vans?|tractors?|tanks?|excavators?|bulldoz[ea]rs?|road rollers?|fork ?lifts?|harvesters?|rovers?|cranes?|ambulances?|limousines?|bikes?|bicycles?|motorbikes?|motorcycles?|scooters?|rickshaws?|engines?|motors?|turbines?|drones?|planes?|aeroplanes?|airplanes?|jets?|biplanes?|aircraft|helicopters?|rockets?|spaceships?|space ?shuttles?|satellites?|submarines?|ships?|boats?|(?:sail|speed|house)[- ]?boats?|ferry|ferries|yachts?|trains?|locomotives?|trams?|houses?|mansions?|villas?|bungalows?|taj ?mahal|castles?|palaces?|forts?|temples?|mosques?|churches|church|skyscrapers?|towers?|buildings?|bridges?|machines?|gear ?box(?:es)?|assembly|assemblies|mechanisms?|chess set|keyboards?",
  // Makes that people name instead of the thing.
  "porsche|ferrari|lamborghini|bugatti|mclaren|bmw|mercedes|audi|tesla|toyota|suzuki|maruti|honda|hyundai|mahindra|tata|thar|jcb|rolls[- ]?royce|royal enfield|ducati|yamaha|ktm|mustang|harley(?:[- ]davidson)?",
  // Spanish
  "coches?|carros?|autos?|automóvil(?:es)?|camión|camiones|avión|aviones|barcos?|naves?|casas?|castillos?|edificios?|motores|motos?|motocicletas?|bicis?|bicicletas?|tren|trenes|máquinas?|dron|helicópteros?|cohetes?|submarinos?|tractores|excavadoras?|puentes?|torres?|catedral(?:es)?|iglesias?|mecanismos?|ajedrez|teclados?",
  // Hindi
  "कार|गाड़ी|गाड़ी|रोबोट|घर|मकान|महल|किला|क़िला|जहाज|जहाज़|जहाज़|नाव|ट्रेन|रेलगाड़ी|रेलगाड़ी|ट्रक|बस|बाइक|मोटरसाइकिल|साइकिल|ऑटोरिक्शा|इंजन|मोटर|ड्रोन|हेलीकॉप्टर|हेलिकॉप्टर|रॉकेट|मशीन|गियरबॉक्स|ट्रैक्टर|एम्बुलेंस|क्रेन|जेसीबी|स्पीडबोट|बोट|रिक्शा|बिल्डिंग|इमारत|ताजमहल|पनडुब्बी|मंदिर|मस्जिद|पुल|पोर्श|पोर्शे|फेरारी|फ़ेरारी|लेम्बोर्गिनी",
  // Malayalam
  "കാർ|കാറ്|കാറു|വണ്ടി|റോബോട്ട്|റോബോട്ടിനെ|റോബോട്|വീട്|വീടു|കൊട്ടാരം|കോട്ട|വിമാനം|കപ്പൽ|ബോട്ട്|വള്ളം|ട്രെയിൻ|തീവണ്ടി|ട്രക്ക്|ലോറി|ബസ്|ബസ്സ്|ബൈക്ക്|സൈക്കിൾ|ഓട്ടോറിക്ഷ|ജീപ്പ്|എൻജിൻ|എഞ്ചിൻ|മോട്ടോർ|ഡ്രോൺ|ഹെലികോപ്റ്റർ|ഹെലികോപ്ടർ|റോക്കറ്റ്|യന്ത്രം|മെഷീൻ|ട്രാക്ടർ|ആംബുലൻസ്|ക്രെയിൻ|ജെസിബി|ഹൗസ്ബോട്ട്|സ്പേസ്ഷിപ്പ്|കെട്ടിടം|ബംഗ്ലാവ്|താജ്മഹൽ|അന്തർവാഹിനി|അമ്പലം|ക്ഷേത്രം|പള്ളി|പാലം|പോർഷെ|പോർഷ്|ഫെരാരി|ലംബോർഗിനി",
  // Russian
  "машин[ау]|автомобиль|робота?|дом|самол[её]т|вертол[её]т|корабль|лодк[ау]|поезд|грузовик|автобус|мотоцикл|велосипед|трактор|танк|двигатель|мотор|дрон|ракет[ау]|механизм|редуктор|шахматы|клавиатур[ау]|подводн\\p{L}+ лодк[ау]|экскаватор|небоскреб|бмв|дворец|крепость|замок с башн\\p{L}*|мост|башн[яю]|порше|феррари|ламборгини",
].join("|");

/** Japanese and Chinese are written without spaces, so these are looked for anywhere. */
const NAMES_CJK = "ロボット|自動車|車|クルマ|くるま|飛行機|ヘリコプター|ロケット|船|ボート|電車|汽車|トラック|バス|バイク|自転車|家|お城|城|エンジン|モーター|ドローン|機械|潜水艦|ビル|トラクター|戦車|新幹線|橋|タワー|ポルシェ|フェラーリ|ランボルギーニ|机器人|汽车|轿车|跑车|卡车|公交车|摩托车|自行车|火车|飞机|直升机|火箭|轮船|房子|城堡|发动机|电机|无人机|机器|保时捷|法拉利|兰博基尼|拖拉机|挖掘机|潜艇|潜水艇|摩天大楼|坦克|高铁|大桥|宫殿|高楼|车";

/** Accents off, on both sides: "avión" is typed "avion" as often. Also two ways of writing the same Malayalam letter. */
const plain = (s: string): string =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").replace(/ര്\u200d/g, "ർ").replace(/ന്\u200d/g, "ൻ").replace(/ല്\u200d/g, "ൽ").replace(/ള്\u200d/g, "ൾ").replace(/ണ്\u200d/g, "ൺ");
const pattern = (source: string, flags: string): RegExp => new RegExp(plain(source), flags);

const L = "[\\p{L}\\p{M}\\p{N}]";
/** The character before is matched too: not every phone's browser knows how to look back in a pattern. */
const NAMED = pattern(`(^|[^\\p{L}\\p{M}\\p{N}])(?:${NAMES})(?!${L})`, "giu");
const NAMED_CJK = pattern(`()(?:${NAMES_CJK})`, "gu");

/** Up to two words between, as in "toy racing car", but not into the next thing named. */
const NEAR = `(?:(?!(?:and|or|a|an|the|with|y|un|una|con|и|और)(?!${L}))${L}+[\\s-]+){0,2}`;
const START = "(?:^|[^\\p{L}\\p{M}\\p{N}])";
/** Small, simple, a toy: said before the big word... */
const SMALL = pattern(
  `${START}(?:toy|mini|miniature|tiny|small|little|simple|basic|easy|cute|cartoon|kids?|kid's|child's|mini|pequeñ[oa]s?|sencill[oa]s?|खिलौना|खिलौने|छोटा|छोटी|छोटे|मिनी|सरल|साधारण|सिंपल|आसान|കളിപ്പാട്ട|കളിപ്പാട്ടം|ടോയ്|ചെറിയ|ചെറു|കുഞ്ഞ്|കുഞ്ഞു|കുഞ്ഞൻ|മിനി|ലളിതമായ|സിമ്പിൾ|игрушечн\\p{L}+|маленьк\\p{L}+|небольш\\p{L}+|прост\\p{L}+|детск\\p{L}+|мини)[\\s-]+(?:सा\\s+|सी\\s+|से\\s+)?${NEAR}(?:(?:model|version|replica|figure)\\s+of\\s+(?:my|the|a|an)\\s+${NEAR})?$`,
  "iu",
);
const SMALL_CJK = pattern("(?:おもちゃの|ミニ|小さな|小さい|簡単な|かんたんな|シンプルな|玩具|迷你|小|简单的?|简易)$", "u");
/** ...or after it. */
const SMALL_AFTER = pattern(`^\\s+(?:toys?|de juguete|pequeñ[oa]s?|sencill[oa]s?|simples?|mini|en miniatura|para niños|खिलौना)(?!${L})|^\\s+കളിപ്പാട്ട|^(?:のおもちゃ|玩具)`, "iu");
/** What stands before a big word and makes it the place or the likeness of what is asked for, not the thing itself. */
const BEFORE = pattern(
  [
    // for it, in it, on it
    `${START}(?:for|in|on|onto|into|inside|under|from|off|against|at|near|behind)\\s+(?:(?:my|the|a|an|your|our|his|her|their)\\s+)?${NEAR}$`,
    `${START}(?:to|of)\\s+(?:my|the|your|our|his|her|their)\\s+${NEAR}$`,
    `${START}(?:para|en|del|al)\\s+(?:(?:el|la|los|las|mi|tu|su|un|una)\\s+)?$`,
    `${START}de\\s+(?:(?:mi|tu|su|el|la)\\s+)?$`,
    `${START}(?:для|на|в|под|к|от|из|с)\\s+(?:(?:мо|тво|сво|наш|ваш)\\p{L}*\\s+)?$`,
    // what they have already: "a stand to display my rc car"
    `${START}(?:display|hold|holds|show|fix|repair|store|keep|park|carry|hang|lock|charge|fits?|open|close)\\s+(?:my|the|your|our|his|her|their)\\s+${NEAR}$`,
    // looks like it
    `${START}(?:like|shape of|form of|como)\\s+(?:(?:my|the|a|an|un|una)\\s+)?${NEAR}$`,
    `${START}(?:в форме|в виде|как)\\s+$`,
    // Japanese and Chinese
    "(?:给|给我的|给你的|在|像|像一辆)$",
  ].join("|"),
  "iu",
);

/** What stands after it and does the same: "car key hook", "car-shaped", "coche de juguete", "कार के लिए". */
const THING =
  "holders?|stands?|mounts?|brackets?|hooks?|rings?|key ?chains?|key ?rings?|keys?|tags?|covers?|cases?|box|boxes|lids?|caps?|signs?|plates?|plaques?|numbers?|shelf|shelves|racks?|hangers?|clips?|knobs?|handles?|badges?|logos?|ornaments?|coasters?|magnets?|cutters?|mou?lds?|wheels?|parts?|trays?|stencils?|organi[sz]ers?|pots?|lamps?|pencils?|chargers?|adapters?|bases?|spacers?|washers?|feet|foot|seats?|lights?|locks?|helmets?|bookends?|bank|ticket";
const AFTER = pattern(
  [
    `^[\\s-]+(?:(?!(?:with|that|which|and|for|to|in|on|having|plus|whose|from|of|a|an|the)(?!${L}))${L}+[\\s-]+){0,2}(?:${THING})(?!${L})`,
    `^(?:[\\s-]?(?:shaped?|style|themed?)|-like)(?!${L})`,
    `^\\s+(?:के|की|का|में|पर|जैसा|जैसी|जैसे|वाला|वाली|वाले|आकार|फोन|ki|ka|ke|फ़ोन|चाबी|होल्डर|स्टैंड|कीचेन|हुक|बॉक्स)(?!${L})`,
    `^\\s+(?:പോലെ|പോലുള്ള|പോലത്തെ|ആകൃതി\\p{L}*|രൂപത്തി\\p{L}*|ടോയ്|ഫോൺ|മൊബൈൽ|താക്കോൽ|ഹോൾഡർ|സ്റ്റാൻഡ്|കീചെയിൻ|കീച്ചെയിൻ|ഹുക്ക്|ബോക്സ്|പെട്ടി|നമ്പർ|പ്ലേറ്റ്)`,
    "^(?:の|用|型|形|椅子|輪|庫|族|具|みたい|のよう|キー|的|模型|手机|手機|载|灯|头盔|上|里|内|ライト|钥匙|支架|架|盒|挂|牌|盖|轮|贴|票|库|把手)",
  ].join("|"),
  "iu",
);

function named(text: string, names: RegExp, toys: boolean): boolean {
  for (const m of text.matchAll(names)) {
    const from = m.index + m[1].length;
    // A comma or a full stop ends what belongs to the word.
    const before = text.slice(0, from).split(/[,;.!?\n。、，！？]/).pop() ?? "";
    const after = text.slice(m.index + m[0].length).split(/[,;.!?\n。、，！？]/)[0];
    const small = SMALL.test(before) || SMALL_CJK.test(before) || SMALL_AFTER.test(after);
    if (small ? toys : !BEFORE.test(before) && !AFTER.test(after)) return true;
  }
  return false;
}

/** `toys`: count a toy or simple one too. Its price is that of any new design, but it is still built of several parts. */
export function asksForBigThing(text: string, { toys = false } = {}): boolean {
  const s = plain(text);
  return named(s, NAMED, toys) || named(s, NAMED_CJK, toys);
}
