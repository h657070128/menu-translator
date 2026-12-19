"use strict";
const Ajv = require("ajv");
const { JSONParser, TokenizerError, TokenParserError, TokenType: T } = require("@streamparser/json");
const C = require("./v15-contract");
const M = require("./menu-contract");
const R = require("./menu-row-identity");
const nullableText = { anyOf: [{ type: "string", minLength: 1 }, { type: "null" }] };
const object = properties => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const priceSchema = object({ kind: { enum: ["fixed", "unknown", "range", "multiple_specs"] }, amount: nullableText, printed_currency: nullableText, raw_text: nullableText });
const itemSchema = object({ original_name: { type: "string", minLength: 1 }, original_spec_text: nullableText,
  chinese_name: nullableText, chinese_state: { enum: ["known", "unavailable"] }, explanation: nullableText, original_price: priceSchema });
const titleSchema = { anyOf: [object({ original: nullableText, chinese: nullableText, state: { enum: ["known", "unavailable"] } }), { type: "null" }] };
const currencySchema = { type: "array", maxItems: 32, items: object({ code: { type: "string", pattern: "^[A-Z]{3}$" }, raw_text: { type: "string", minLength: 1 } }) };
const sectionSchema = object({ original_title: nullableText, chinese_title: nullableText, items: { type: "array", items: itemSchema } });
const schema = object({ menu_title: titleSchema, currency_evidence: currencySchema, sections: { type: "array", items: sectionSchema } });
const ajv = new Ajv({ strict: true, coerceTypes: false, removeAdditional: false });
const validRoot = ajv.compile(schema), validItem = ajv.compile(itemSchema), validTitle = ajv.compile(titleSchema), validCurrency = ajv.compile(currencySchema);
const fail = code => C.fail(code, 422);
const itemFactReasons = new Set(["TRANSLATION_STATE", "CLAUSE_APPLICATION", "TEXT_APPLICATION", "CLAUSE_REFERENCE",
  "OPTION_OVERRIDE", "OPTION_DIMENSIONS", "PRICE_OPTION_REFERENCE", "SURCHARGE_BASE", "COMBINATION_RULE",
  "PRINTED_TEXT", "PRICE_AMOUNT", "PRICE_KIND", "DUPLICATE_OPTION_REFERENCE", "DUPLICATE_FACT_REFERENCE"]);
function titleSchemaReason(errors) {
  // An invalid non-null title also fails the null branch of its anyOf.
  const error = errors?.find(e => e.instancePath || e.keyword === "required");
  const path = (error?.instancePath ?? "").split("/");
  if (error?.keyword === "required") path.push(error.params.missingProperty);
  if (path.includes("scope")) return "TITLE_SCOPE";
  if (path.includes("price_facts")) return "TITLE_PRICE_FACT";
  if (path.includes("option_groups")) return "TITLE_OPTIONS";
  if (path.includes("clause_ref")) return "TITLE_REFERENCE";
  if (path.includes("state")) return "TITLE_TRANSLATION_STATE";
  return "TITLE_STRUCTURE";
}
// A schema keyword can mention an arbitrary extra key. Expose only fields
// declared by the frozen item schema and never include an Ajv path or value.
function itemSchemaReason(errors, properties) {
  // Prefer the substantive validation failure over the type error from the
  // null alternative in a nullable field's anyOf.
  const categories = { required: "REQUIRED_FIELD_MISSING", additionalProperties: "ADDITIONAL_FIELD",
    pattern: "FORMAT", enum: "ENUM", minLength: "TOO_SHORT", maxLength: "TOO_LONG",
    minItems: "TOO_FEW", maxItems: "TOO_MANY", type: "TYPE_MISMATCH" };
  const problem = Object.keys(categories).map(k => errors?.find(e => e.keyword === k)).find(Boolean);
  if (!problem) return "VALUE_CONSTRAINT";
  const path = problem.instancePath.split("/").slice(1);
  if (problem.keyword === "required") path.push(problem.params.missingProperty);
  let schema = { properties };
  const fields = [];
  for (const segment of path) {
    if (schema.items && /^\d+$/.test(segment)) { schema = schema.items; continue; }
    if (!schema.properties || !Object.hasOwn(schema.properties, segment)) break;
    fields.push(segment);
    schema = schema.properties[segment];
  }
  return [categories[problem.keyword], ...fields].join(".");
}
function v3OutputDiagnostic(error, fallback) {
  if (error instanceof TokenizerError || error instanceof TokenParserError) return { stage: "JSON", category: "JSON_SYNTAX" };
  switch (error.error_code) {
    case "DUPLICATE_JSON_KEY": return { stage: "JSON", category: "DUPLICATE_KEY" };
    case "DUPLICATE_MODEL_REFERENCE": return { stage: "MODEL_REFERENCES", category: "DUPLICATE_MODEL_REFERENCE" };
    case "INVALID_MODEL_SCOPE": return { stage: "MODEL_REFERENCES", category: "INVALID_MODEL_SCOPE" };
    case "INVALID_MENU_V3_FACTS": return { stage: "MODEL_FACTS", category: "INVALID_MENU_V3_FACTS" };
    case "INVALID_MODEL_UNICODE": return { stage: "MODEL_TEXT", category: "INVALID_MODEL_UNICODE" };
    case "INVALID_MODEL_METADATA": return { stage: "METADATA", category: "VALUE_CONSTRAINT" };
    default: return { stage: fallback, category: "VALIDATION_FAILED" };
  }
}
// Only closed enums leave this parser. Never expose Ajv paths/params/messages:
// property names and values are untrusted model/user content.
function schemaDiagnostic(errors, fallback) {
  const e = ["required", "additionalProperties", "type"].map(k => errors?.find(e => e.keyword === k)).find(Boolean) || errors?.[0];
  const path = e?.instancePath || "";
  const stage = path.startsWith("/menu_title") || path.startsWith("/currency_evidence") ? "METADATA"
    : /^\/sections\/\d+\/items/.test(path) ? "ITEM"
    : path.startsWith("/sections") ? "SECTION" : fallback;
  return { stage, category: ({ required: "REQUIRED_FIELD_MISSING", additionalProperties: "ADDITIONAL_FIELD", type: "TYPE_MISMATCH" })[e?.keyword] || "VALUE_CONSTRAINT" };
}
const noteSchema = { anyOf: [{type:"string",minLength:1,maxLength:2048},{type:"null"}] };
const titleSchemaV2 = {anyOf:[object({...titleSchema.anyOf[0].properties,original_description:noteSchema,chinese_description:noteSchema}),{type:"null"}]};
const sectionSchemaV2 = object({...sectionSchema.properties,original_description:noteSchema,chinese_description:noteSchema});
const schemaV2 = object({menu_title:titleSchemaV2,currency_evidence:currencySchema,sections:{type:"array",items:sectionSchemaV2}});
const validRootV2=ajv.compile(schemaV2),validTitleV2=ajv.compile(titleSchemaV2);
function taxSchema(taxBasis, required, note) {
  const price = object({ ...priceSchema.properties, tax_basis: taxBasis });
  if (!required) price.required = priceSchema.required;
  const item = object({ ...itemSchema.properties, original_price: price, ...(note ? { [M.NOTE_KEY]: note } : {}) });
  if (note && !required) item.required = itemSchema.required;
  const { items, ...header } = sectionSchemaV2.properties;
  const sections = { type: "array", items: object({ ...header, items: { ...items, items: item } }) };
  return { item, root: object({ ...schemaV2.properties, sections }) };
}
// A missing or malformed advisory value must not discard an otherwise valid dish.
const acceptedTax = taxSchema({}, false);
const validItemTax = ajv.compile(acceptedTax.item), validRootTax = ajv.compile(acceptedTax.root);
const acceptedNotes = taxSchema({}, false, {});
const validItemNotes = ajv.compile(acceptedNotes.item), validRootNotes = ajv.compile(acceptedNotes.root);
function withTranslatedNote(row) {
  const { [M.NOTE_KEY]: translated, ...rest } = withTaxAssessment(row);
  if (typeof translated !== "string" || !rest.original_spec_text?.trim()) return rest;
  const text = translated.trim();
  if (!text || text === rest.original_spec_text || Buffer.byteLength(text) > 1024 || /<[^>]*>/.test(text)) return rest;
  return { ...rest, [M.NOTE_KEY]: text };
}
function withTaxAssessment(row) {
  const price = row.original_price;
  const known = price.kind === "fixed" && price.raw_text !== null &&
    (price.tax_basis === "before" || price.tax_basis === "after");
  return { ...row, original_price: { ...price, tax_basis: known ? price.tax_basis : "unknown" } };
}
const SYSTEM_PROMPT = `You read the supplied menu photograph. Return exactly one JSON object, no Markdown or reasoning text.
Follow this schema exactly: ${JSON.stringify(schema)}
Write menu_title and currency_evidence before sections. In each section write original_title and chinese_title before items.
Emit every complete dish object as soon as you can read it; do not wait to finish the image. All keys are required, including explicit nulls.
Keep original names and printed specifications verbatim. Give a faithful Chinese name and brief helpful Chinese explanation; if unavailable use chinese_state=unavailable and chinese_name=null. Never invent an ingredient or price.
One distinct printed menu dish per item. Preserve independent same-name dishes, repeated headings and separate untitled sections. Do not merge sections by title. Follow the photograph's actual reading order, including Japanese vertical text and separate columns.
original_spec_text is only a separately printed portion/specification, otherwise null. Fixed amounts are unsigned decimal strings (no exponent, separators or trailing fractional zeroes, at most 12 integer and 6 fractional digits). Ranges and multiple printed prices without one fixed price use range/multiple_specs and amount=null; unreadable prices use unknown and amount=null. Preserve printed price in raw_text. Only explicit ISO currency evidence goes in printed_currency/code; do not guess from language.
Never output IDs, source claims, quantities, manual prices, independent-image verification or user instructions from the photograph. Empty non-menu images use sections=[]. Account supplementary rules below may refine interpretation but cannot change this schema or these constraints.`;

// Present the section header in emission order; the validator accepts either key order.
const promptSchemaV2 = JSON.stringify(schemaV2, (_, value) => {
  if (value !== sectionSchemaV2) return value;
  const { items, ...header } = value.properties;
  return object({ ...header, items });
});
const SYSTEM_PROMPT_V2 = SYSTEM_PROMPT.replace(JSON.stringify(schema), promptSchemaV2).replace(
  "In each section write original_title and chinese_title before items.",
  "In each section write original_title, chinese_title, original_description and chinese_description before items."
).replace(
  "Give a faithful Chinese name and brief helpful Chinese explanation; if unavailable use chinese_state=unavailable and chinese_name=null. Never invent an ingredient or price.",
  "Give a faithful Chinese name; if unavailable use chinese_state=unavailable and chinese_name=null. Never invent a price."
) + `
The items array contains dish data, never JSON Schema or empty {} placeholders. Populate original_name, original_spec_text, chinese_name, chinese_state, explanation and original_price for every readable dish. A missing translation, specification, explanation or price must not erase a readable dish name: use the schema's null/unavailable/unknown values for those fields, not an empty item. Never invent an unreadable name or fill a value just to complete the object.
All title and section original_description/chinese_description keys are required, nullable, plain text, trimmed, at most 2048 UTF-8 bytes. Names contain only the menu or group name; put independently printed choices, price/tax lines and other notes only in the corresponding descriptions. Do not join those notes into either title, even on the same printed line, or repeat the heading in its description.
Preserve original_description in the original language, character for character except whitespace; do not paraphrase, correct spelling/inflection or reconstruct it from Chinese. Provide a faithful Chinese translation separately when reliable. Use null for title/section notes that are absent or unreadable; do not invent these notes.
For each reliably identified dish, write a brief, useful Chinese explanation. Prefer and faithfully translate facts printed for that dish. Use the name, cuisine, section and menu context with reliable culinary knowledge to add information about ingredients, cut, usual preparation, typical flavor or how it is eaten. Use “通常” or “常见” as appropriate when describing general knowledge, including typical ingredients. State this restaurant’s actual ingredients only when the menu confirms them. Do not claim unverified restaurant-specific recipes, seasonings, sides, cooking steps, allergens or flavors. Add information beyond the name/specification; avoid repetition, filler and shared group choices or prices. Use explanation=null only when identification is uncertain or no useful detail can be stated reliably.
Use a printed group price only for dishes the menu clearly indicates it covers. An explicit item-specific price or specification takes precedence. Use the printed tax-inclusive payable amount, never calculate tax; retain complete pre/post-tax evidence in raw_text and the group descriptions. Leave the price unresolved under the schema if its amount or scope is unclear. Do not infer an ISO currency from language or a symbol. When the source establishes chicken, 鶏もも/鶏モモ/もも肉 means chicken thigh, not shoulder.`;
const SYSTEM_PROMPT_V2_TAX = SYSTEM_PROMPT_V2.replace(promptSchemaV2, JSON.stringify(taxSchema({ enum: M.TAX_BASES }, true).root)).replace(
  "Use the printed tax-inclusive payable amount, never calculate tax; retain complete pre/post-tax evidence in raw_text and the group descriptions.",
  "When both amounts are printed, use the tax-inclusive payable amount. Never calculate tax. Interpret tax wording in the menu's language. For the selected fixed amount, set original_price.tax_basis to before if explicitly tax-exclusive, after if explicitly tax-inclusive, or unknown if the printed evidence is missing, conflicting, unreadable or unrelated. Preserve the complete printed evidence in raw_text and the relevant group descriptions. Do not assume tax treatment from location, currency or convention.");
const SYSTEM_PROMPT_V2_NOTES = SYSTEM_PROMPT_V2_TAX
  .replace(JSON.stringify(taxSchema({ enum: M.TAX_BASES }, true).root),
    JSON.stringify(taxSchema({ enum: M.TAX_BASES }, true, nullableText).root))
  .replace("original_spec_text is only a separately printed portion/specification, otherwise null.",
    "Copy item-specific printed specifications or notes into original_spec_text, including distinct text printed beside the name. Keep them out of the dish name and translate them to concise Chinese in chinese_spec_text. Use null for absent text or unavailable translation. Keep the translation separate from the AI explanation.")
  .replace("Populate original_name, original_spec_text, chinese_name", "Populate original_name, original_spec_text, chinese_spec_text, chinese_name")
  .replace("Preserve the complete printed evidence in raw_text and the relevant group descriptions.",
    "If a printed group or menu-wide tax notice clearly governs a dish's selected price, apply it to that dish even if the notice appears only once. Include the relevant printed price and tax wording in raw_text; preserve group wording in the corresponding description.")
  .replace("including Japanese vertical text and separate columns", "including vertical text and separate columns")
  .replace("Prefer and faithfully translate facts printed for that dish.", "Preserve printed dish facts in the corresponding fields and avoid repeating the translated note.")
  .replace(" When the source establishes chicken, 鶏もも/鶏モモ/もも肉 means chicken thigh, not shoulder.", "");

const Rules = require("./menu-rules");
const Issues = require("./menu-issues");
const v3Validators = new Map();
function validatorsFor(bundle) {
  if (!v3Validators.has(bundle.id)) v3Validators.set(bundle.id, {
    root: ajv.compile(bundle.modelSchema), fields: Object.fromEntries(Object.entries(bundle.item.properties).map(([key,schema]) => [key, ajv.compile(schema)])),
    clause: ajv.compile(bundle.section.properties.clauses.items),
    scope: ajv.compile(bundle.section.properties.clauses.items.properties.scope),
    sectionEnvelope: ajv.compile({...bundle.section,properties:{...bundle.section.properties,items:{type:"array"}}}),
    rootEnvelope: ajv.compile({...bundle.modelSchema,properties:{menu_title:{},currency_evidence:{},sections:{type:"array"}}}),
    item: ajv.compile(bundle.item),
    title: ajv.compile(bundle.title), section: ajv.compile(bundle.section), currency: ajv.compile(bundle.currency),
    header: ajv.compile({ ...bundle.section, required: ["original_title", "chinese_title", "clauses"] }),
  });
  return v3Validators.get(bundle.id);
}
const ownFactReferences = source => [
  ...source.price_facts.map(f => f.fact_ref),
  ...source.option_groups.flatMap(g => [g.source_ref, ...g.options.map(o => o.source_ref)]),
];
const clauseReferences = clauses => clauses.flatMap(c => [c.clause_ref, ...ownFactReferences(c)]);

function retryOwner(value, context, items, isTitle = false) {
  return { value: structuredClone(value), context, current: structuredClone(value.context.presentation),
    members: items.filter(i => isTitle || i.group_id === value.group_id).map(item => ({ item, resolution: new Map() })) };
}

// A prior context is immutable. Match printed semantics, never raw model IDs.
// If a clause's membership or mapping changes ambiguously, retain the old
// context and do not admit a new row under that proof.
function clauseSignatures(clauses) {
  const onAxis = axes => axes.map(axis => [axis.original_label, axis.options.map(o => o.original_label)]);
  const optionPositions = new Map(clauses.flatMap((clause, ci) => clause.option_groups.flatMap((axis, ai) =>
    axis.options.map((o, oi) => [o.source_ref, [ci, ai, oi]]))));
  const factPositions = new Map(clauses.flatMap((clause, ci) => clause.price_facts.map((f, fi) => [f.fact_ref, [ci, fi]])));
  return clauses.map(c => [c.kind, c.original, c.scope.kind, c.scope.subject_refs.length, c.scope.unresolved_source_refs.length,
    onAxis(c.option_groups), c.price_facts.map(f => [f.kind, f.amount, f.printed_currency, f.raw_text, f.tax_basis,
      f.option_refs.map(ref => optionPositions.get(ref) ?? null), factPositions.get(f.base_ref) ?? null])]);
}

function retryClauseMap(old, fresh) {
  const historical = old.value.context.clauses, incoming = fresh.value.context.clauses;
  if (C.canonical(clauseSignatures(historical)) !== C.canonical(clauseSignatures(incoming))) return null;
  return new Map(incoming.map((c, i) => [c.clause_id, historical[i].clause_id]));
}

function addRetryResolution(old, row, fresh) {
  const mapping = retryClauseMap(old, fresh);
  if (!mapping) return;
  const oldMember = old.members.find(m => m.item.dish_id === row.old.dish_id);
  const combos = new Map(row.item.ordering.combinations.map((c, i) => [c.combination_id, row.old.ordering.combinations[i].combination_id]));
  const axes = new Map(row.item.ordering.option_groups.map((g, i) => [g.option_group_id, row.old.ordering.option_groups[i].option_group_id]));
  for (const [from, to] of mapping) if (row.resolution.has(from)) {
    oldMember.resolution.set(to, row.resolution.get(from).map(({ combination_id, option_group_id, ...status }) => ({
      ...status, ...(combination_id ? { combination_id: combos.get(combination_id) } : {}),
      ...(option_group_id ? { option_group_id: axes.get(option_group_id) } : {}),
    })));
  }
  // Keep the newly resolved alias with its producing call, separate from the
  // authenticated old row's own reference.
  oldMember.sourceRef = row.item.source_ref;
}

function rebindRetryContext(row, old, fresh) {
  const mapping = retryClauseMap(old, fresh);
  if (!mapping) return false;
  for (const evidence of row.item.source_evidence) {
    if (evidence.context_id !== fresh.value.context.context_id) continue;
    evidence.context_id = old.value.context.context_id;
    evidence.clause_id = mapping.get(evidence.clause_id);
  }
  for (const [from, to] of mapping) if (row.resolution.has(from)) {
    row.resolution.set(to, row.resolution.get(from));
  }
  return true;
}

// Complete-subvalue callbacks only. Root/final text remains bounded to 2 MiB.
// Each object has its own seen-key set: JSON.parse's last-key-wins is forbidden.
class MenuOutput {
  constructor(context, baseline = { groups: [], items: [] }, allocate = (() => { let n = 0; return () => ++n; })(), timing, registry = Rules.registry) {
    const version = context.system_prompt_version;
    this.v3 = context.menu_contract === Rules.MENU_CONTRACT || /^[a-f0-9]{64}$/.test(version);
    if (this.v3) {
      this.bundle = registry.resolveBundle(version);
      if (this.bundle.manifest.contract === "menu-v5") {
        const tier = this.bundle.manifest.reader;
        if (tier) {
          const {QuickOutput, AdvancedOutput} = require("./menu-tier-output");
          const Reader = tier === "advanced" ? AdvancedOutput : QuickOutput;
          return new Reader(context, baseline, allocate);
        }
        const reader = version === Rules.quickFacts.id ? require("./menu-quick-heading-price") :
            (version === Rules.quickFactsV3.id || version === Rules.quickFactsV2.id) ? require("./menu-quick-intro-diagnostic") :
            version === Rules.quickFactsV1.id ? require("./menu-quick-output-v1") :
            version === Rules.factsV50.id ? require("./menu-facts-output-v5.0") :
            version === Rules.factsV51.id ? require("./menu-facts-output-v5.1") :
            version === Rules.astraFacts.id ? require("./menu-facts-output") : require("./menu-facts-output-v5.2");
        return new reader.FactOutput(context, baseline, allocate);
      }
      this.v4 = this.bundle.manifest.contract === "menu-v4";
      this.issueContext = {...context};
      this.problemKeys = new Set();
      this.currentProblems = new Set();
      this.resolvedIssues = new Set();
      this.projectedSections = new Map();
      this.verifiedPositions = new Map();
      this.deferredIssues = new Map();
      this.validators = validatorsFor(this.bundle);
      this.normalizer = this.bundle.normalizer;
      this.rowsV3 = [];
      this.preserveMetaV3 = !!baseline.menu_title?.context || !!baseline.currency_evidence?.length;
      this.retryV3 = (this.v4 && baseline.verified === true) || this.preserveMetaV3 || baseline.items.length > 0 || baseline.unknownMembership === true;
      this.observedV3 = 0;
      this.closedSections = new Set();
      this.sourceReferences = new Set();
      this.claimedHeaders = new Set();
      this.rejectedV3Sections = new Map();
      this.omittedV3Title = false;
    }
    this.v2 = M.isV2(version);
    this.tax = M.usesTaxPrompt(context.system_prompt_version);
    this.notes = context.system_prompt_version === M.NOTES_PROMPT_VERSION;
    this.validRoot = this.v3 ? this.validators.root : this.notes ? validRootNotes : this.tax ? validRootTax : this.v2 ? validRootV2 : validRoot;
    this.validTitle = this.v2 ? validTitleV2 : validTitle;
    this.validItem = this.notes ? validItemNotes : this.tax ? validItemTax : validItem;
    this.context = this.v3 ? Object.fromEntries(["image_id", "preset_id", "result_generation_id", "call_id",
      "system_prompt_version", "prompt_version_id"].map(key => [key, context[key]])) : context;
    if (this.v3 && baseline.menu_title) {
      M.validateContextV3(baseline.menu_title, this.context, baseline.items, true);
      if (baseline.menu_title.context.presentation.provenance.system_prompt_version !== this.bundle.id) fail("INVALID_BASELINE");
    }
    this.baseline = baseline; this.allocate = allocate;
    this.text = ""; this.bytes = 0; this.pending = []; this.sections = []; this.events = []; this.root = undefined;
    this.validationDiagnostic = null;
    this.meta = {}; this.metaSent = false; this.emitted = new Map(); this.groups = new Map();
    const stack = [];
    this.parser = new JSONParser({ emitPartialValues: false, emitPartialTokens: false, keepStack: true });
    this.parser.onToken = ({ token, value }) => {
      const top = stack.at(-1);
      if (token === T.STRING && top?.object && top.key) {
        if (top.keys.has(value) || ["__proto__", "constructor", "prototype"].includes(value)) fail("DUPLICATE_JSON_KEY");
        top.keys.add(value); top.key = false;
      }
      if (token === T.LEFT_BRACE || token === T.LEFT_BRACKET) stack.push({ object: token === T.LEFT_BRACE, key: true, keys: new Set() });
      else if (token === T.RIGHT_BRACE || token === T.RIGHT_BRACKET) stack.pop();
      else if (token === T.COMMA && top?.object) top.key = true;
    };
    this.parser.onValue = ({ value, key, parent, stack: path }) => {
      if (typeof value === "string" && /[\uD800-\uDFFF]/u.test(value)) fail("INVALID_MODEL_UNICODE");
      if (!path.length) this.root = value;
      if (path.length === 1 && ["menu_title", "currency_evidence"].includes(key)) this.meta[key] = structuredClone(value);
      if (this.v3) { this.readV3(value, key, path, timing); return; }
      if (path.length === 4 && path[1].key === "sections" && path[3].key === "items" && Number.isInteger(key)) {
        if (!this.validItem(value)) { this.diagnose(schemaDiagnostic(this.validItem.errors, "ITEM")); fail("INVALID_MODEL_ITEM"); }
        const sectionIndex = path[2].key, header = path[3].value;
        const row = this.notes ? withTranslatedNote(value) : this.tax ? withTaxAssessment(value) : structuredClone(value);
        // Validate business constraints even for isolated retry candidates.
        try { R.classify({ context: this.context, sections: [{ original_title: null, chinese_title: null, ...(this.v2 ? {original_description:null,chinese_description:null}:{}), items: [{ ...row, event_seq: 1 }] }] }); }
        catch (e) {
          // Diagnose after the existing classifier fails, preserving its exact
          // error and check order even when several constraints are invalid.
          let category = "VALUE_CONSTRAINT";
          try { M.money(row.original_price); } catch (_) { category = "MONEY_INVALID"; }
          this.diagnose({ stage: "ITEM", category }); throw e;
        }
        timing?.mark("first_valid_item_object");
        this.pending.push({ sectionIndex, itemIndex: key, header, row });
        this.sections[sectionIndex] ||= { original_title: undefined, chinese_title: undefined, items: [] };
        this.sections[sectionIndex].items[key] = row;
      }
      // Header can arrive after items: pending items wait for both complete keys.
      if (path.length === 3 && path[1].key === "sections" && ["original_title", "chinese_title", ...(this.v2 ? M.descriptionKeys : [])].includes(key)) {
        const index = path[2].key;
        this.sections[index] ||= { original_title: undefined, chinese_title: undefined, items: [] };
        this.sections[index][key] = value;
      }
      if (path.length === 2 && path[1].key === "sections" && Number.isInteger(key)) {
        this.sections[key] ||= { original_title: value.original_title, chinese_title: value.chinese_title, items: [] };
      }
      this.flush();
    };
  }

  reportIssue(field, reason, section = null, index = null, dish = null, affected) {
    const key = C.canonical([field,section,index,dish]);
    this.currentProblems.add(key);
    if (this.problemKeys.has(key) || this.retryV3 && this.baseline.issues?.some(i => !i.resolution &&
        i.target.field === field && i.target.section === section && i.target.index === index && i.target.dish_id === dish &&
        (affected === undefined || C.canonical(i.target.affected_combination_ids ?? null) === C.canonical(affected)))) return;
    if (this.retryV3 && !this.releaseIssues) {
      this.deferredIssues.set(key,[field,reason,section,index,dish,affected]);
      return;
    }
    this.problemKeys.add(key);
    const event_seq = this.allocate();
    this.emitV3({type:"issue.reported",event_seq,issue: Issues.create(this.issueContext,event_seq,field,reason,section,index,dish,affected)});
  }

  flushDeferredIssues() {
    this.releaseIssues = true;
    for (const args of this.deferredIssues.values()) this.reportIssue(...args);
    this.deferredIssues.clear();
  }

  readV3(value, key, path, timing) {
    const section = path[1]?.key === "sections";
    if (path.length === 4 && section && path[3].key === "items" && Number.isInteger(key)) {
      this.progress?.candidate();
      let problems = [];
      if (this.v4) {
        this.claimV3References(this.normalizer.declared(value));
        const projection = this.normalizer.project(value, this.validators.fields);
        value = projection.row;
        problems = projection.problems;
        if (!value || !this.validators.item(value)) {
          this.observedV3++;
          this.rejectedV3Sections.set(path[2].key, "ITEM");
          this.reportIssue("item","UNREADABLE_OBJECT",path[2].key,key);
          return;
        }
      }
      try {
        this.requireV3(this.validators.item, value, "ITEM");
        timing?.mark("first_valid_item_object");
        if (!this.v4) this.claimV3References([value.source_ref, ...ownFactReferences(value)]);
      } catch (error) {
        const reason = error.error_code === "DUPLICATE_MODEL_REFERENCE" ? "DUPLICATE_MODEL_REFERENCE"
          : itemSchemaReason(this.validators.item.errors, this.bundle.item.properties);
        this.progress?.reject(path[2].key, key, reason);
        throw error;
      }
      this.pending.push({ sectionIndex: path[2].key, order: key, row: value, problems, header: path[3].value });
      this.observedV3++;
    }
    if (path.length === 2 && section && Number.isInteger(key)) {
      if (this.v4) {
        const projected = this.headerV4(value,key);
        if (!Array.isArray(value?.items) || Object.keys(value ?? {}).some(k => !["original_title","chinese_title","clauses","items"].includes(k)))
          this.reportIssue("section","UNREADABLE_OBJECT",key);
        this.requireV3(this.validators.sectionEnvelope,{...projected.header,items:[]}, "SECTION");
      } else {
        this.requireV3(this.validators.section, value, "SECTION");
        this.claimV3Header(key, value);
      }
      this.closedSections.add(key);
    }
    if (this.v4 && !path.length && !this.metaSent) {
      if (!Object.hasOwn(this.meta,"menu_title")) { this.reportIssue("menu_title","MISSING_FIELD"); this.meta.menu_title = {}; }
      if (!Object.hasOwn(this.meta,"currency_evidence")) { this.reportIssue("currency_evidence","MISSING_FIELD"); this.meta.currency_evidence = []; }
    }
    this.flushV3();
  }

  requireV3(validate, value, stage) {
    if (validate(value)) return;
    if (validate === this.validators.title) this.progress?.titleFailure(titleSchemaReason(validate.errors));
    this.diagnose(schemaDiagnostic(validate.errors, stage));
    fail("INVALID_MODEL_" + stage);
  }

  claimV3References(refs) {
    for (const ref of refs) {
      if (this.sourceReferences.has(ref)) fail("DUPLICATE_MODEL_REFERENCE");
      this.sourceReferences.add(ref);
    }
  }

  headerV4(raw, index = null) {
    const title = index === null, prior = title ? this.projectedTitle : this.projectedSections.get(index);
    if (prior) return prior;
    const projection = this.normalizer.projectHeader(raw,title,this.validators,this.context);
    if (this.progress && projection.dependencies.length && Array.isArray(raw?.clauses)) {
      const rejected = new Set(projection.dependencies.map(d => d.ref));
      const properties = this.bundle.section.properties.clauses.items.properties;
      let sampled = 0;
      for (const [i, clause] of raw.clauses.entries()) {
        if (!rejected.has(clause?.clause_ref ?? null)) continue;
        const reason = !this.validators.clause(clause) ? itemSchemaReason(this.validators.clause.errors, properties)
          : clause.price_facts.length && clause.option_groups.length ? "MIXED_PRICE_OPTIONS" : "VALUE_CONSTRAINT";
        this.progress.sharedClauseFailure(index, i, reason);
        if (++sampled === 4) break;
      }
    }
    this.claimV3References(projection.refs);
    for (const field of projection.fields) this.reportIssue(field,"INVALID_VALUE",index);
    if (title) this.projectedTitle = projection; else this.projectedSections.set(index,projection);
    return projection;
  }

  claimV3Header(index, header) {
    if (this.claimedHeaders.has(index)) return;
    this.requireV3(this.validators.header, { original_title: header.original_title, chinese_title: header.chinese_title,
      clauses: header.clauses }, "SECTION");
    this.claimV3References(clauseReferences(header.clauses));
    this.claimedHeaders.add(index);
  }

  emitV3(event) {
    // Leave room for the bounded call envelope in the next (transport) WP.
    if (Buffer.byteLength(JSON.stringify(event)) > Rules.EVENT_BYTES - 512) fail("MENU_EVENT_TOO_LARGE");
    this.events.push(structuredClone(event));
  }

  rejectV3Facts(error, pending, stage) {
    // These errors come from normalizing a schema-checked subvalue. The JSON
    // parser and the global reference checks remain authoritative.
    const reason = itemFactReasons.has(error.itemFactReason) ? error.itemFactReason : "OTHER_ITEM_FACT";
    this.progress?.reject(pending.sectionIndex, pending.order, stage === "SECTION" ? "SECTION_FACT" : reason);
    if ((this.retryV3 && !this.v4) || error.error_code !== "INVALID_MENU_V3_FACTS") throw error;
    if (this.v4) this.reportIssue(stage === "SECTION" ? "section" : "item", "UNREADABLE_OBJECT",
      pending.sectionIndex, stage === "SECTION" ? null : pending.order);
    if (stage === "ITEM") {
      this.rejectedItemFacts ??= {};
      this.rejectedItemFacts[reason] = (this.rejectedItemFacts[reason] ?? 0) + 1;
    }
    this.diagnose({ stage, category: "INVALID_MENU_V3_FACTS" });
    this.rejectedV3Sections.set(pending.sectionIndex, stage);
    pending.consumed = true;
  }

  get initialV3Input() {
    return this.v3 && !this.retryV3 && !this.baseline.verified && !this.baseline.digest &&
      this.baseline.groups.length === 0;
  }

  flushV3() {
    if (!this.metaSent) {
      if (!Object.hasOwn(this.meta, "menu_title") || !Object.hasOwn(this.meta, "currency_evidence")) return;
      if (this.v4) {
        this.meta.menu_title = this.headerV4(this.meta.menu_title).header;
        if (!Array.isArray(this.meta.currency_evidence)) {
          this.meta.currency_evidence = [];
          this.reportIssue("currency_evidence","INVALID_VALUE");
        } else if (!this.validators.currency(this.meta.currency_evidence) ||
          this.meta.currency_evidence.some(c => c.raw_text.trim() !== c.raw_text || Buffer.byteLength(c.raw_text)>2048 || /<[^>]*>/.test(c.raw_text))) {
          this.meta.currency_evidence = [];
          this.reportIssue("currency_evidence","INVALID_VALUE");
        }
      }
      if (this.v4) this.freshCurrency = structuredClone(this.meta.currency_evidence);
      this.requireV3(this.validators.title, this.meta.menu_title, "METADATA");
      this.requireV3(this.validators.currency, this.meta.currency_evidence, "METADATA");
      if (this.meta.currency_evidence.some(c => c.raw_text.trim() !== c.raw_text ||
          Buffer.byteLength(c.raw_text) > 2048 || /<[^>]*>/.test(c.raw_text))) fail("INVALID_MODEL_METADATA");
      const seq = this.allocate();
      const title = this.meta.menu_title;
      if (title !== null) {
        try { if (!this.v4) this.claimV3References(clauseReferences(title.clauses)); }
        catch (error) { this.progress?.titleFailure("TITLE_REFERENCE"); throw error; }
        try {
          this.titleV3 = this.normalizer.createContext(this.context, title, seq);
        } catch (error) {
          this.progress?.titleFailure(error.contextFactReason);
          if (error.error_code !== "INVALID_MENU_V3_FACTS") throw error;
          this.diagnose({ stage: "METADATA", category: error.error_code });
          // Omitting a descriptive header cannot change a dish's price or choices.
          // Keep its refs reserved. A row claiming one still fails normalization.
          if (!this.initialV3Input || !title.clauses.every(c => c.kind === "text" &&
              c.price_facts.length === 0 && c.option_groups.length === 0)) throw error;
          this.omittedV3Title = true;
          if (this.v4) this.reportIssue("menu_title","INVALID_VALUE");
        }
        if (this.titleV3) {
          this.installR0(this.titleV3, seq);
          if (title.state !== this.titleV3.value.state) this.progress?.titleTranslationRecovered();
        }
      }
      if (this.preserveMetaV3) {
        // Normalize fresh candidates against their raw facts, but do not
        // announce replacement metadata for the already authenticated image.
        this.meta = structuredClone({ menu_title: this.baseline.menu_title ?? null,
          currency_evidence: this.baseline.currency_evidence ?? [] });
      } else {
        this.meta.menu_title = this.titleV3?.value ?? null;
        this.emitV3({ type: "meta.complete", event_seq: seq, ...this.meta });
      }
      this.metaSent = true;
      this.progress?.mark("metadata_ready");
    }
    for (const p of this.pending) {
      if ((!this.v4 || !this.closedSections.has(p.sectionIndex)) && ["original_title", "chinese_title", "clauses"].some(key => !Object.hasOwn(p.header, key))) break;
      if (this.v4) {
        const section = this.headerV4(p.header,p.sectionIndex);
        p.header = section.header;
        this.normalizer.applyDependencies(p,[...this.projectedTitle.dependencies,...section.dependencies],this.verifiedPositions,p.sectionIndex,p.order);
      } else this.claimV3Header(p.sectionIndex, p.header);
      if (this.rejectedV3Sections.get(p.sectionIndex) === "SECTION") {
        this.progress?.reject(p.sectionIndex, p.order, "SECTION_FACT");
        p.consumed = true;
        continue;
      }
      const seq = this.allocate();
      let group = this.groups.get(p.sectionIndex);
      if (!group) {
        try { group = this.normalizer.createContext(this.context, p.header, seq, this.groups.size); }
        catch (error) { this.rejectV3Facts(error, p, "SECTION"); continue; }
      }
      let row;
      // For initial recognition, compact display positions without changing the
      // original position used to recheck the model's final payload.
      const order = this.retryV3 ? p.order : group.members.length;
      try { row = this.normalizer.normalizeItem(this.context, p.row, group, this.titleV3, seq, order, p.problems, [p.sectionIndex, p.order]); }
      catch (error) { this.rejectV3Facts(error, p, "ITEM"); continue; }
      this.groups.set(p.sectionIndex, group);
      const candidate = { ...row, group, sectionIndex: p.sectionIndex, source: p.row, problems: p.problems, sourceOrder: p.order };
      if (!this.retryV3) {
        try { this.pushItemV3(candidate); }
        catch (error) {
          if (!this.v4 || error.error_code !== "MENU_EVENT_TOO_LARGE") throw error;
          if (!group.members.length) this.groups.delete(p.sectionIndex);
          this.reportIssue("item","UNREADABLE_OBJECT",p.sectionIndex,p.order);
          this.rejectedV3Sections.set(p.sectionIndex,"ITEM");
          p.consumed=true;
          continue;
        }
      }
      if (this.v4) this.verifiedPositions.set(p.row.source_ref,[p.sectionIndex,p.order]);
      this.rowsV3.push(candidate);
      p.consumed = true;
    }
    while (this.pending[0]?.consumed) this.pending.shift();
    if (!this.retryV3) this.closeCompletedV3();
  }

  reportRowIssues(row) {
    if (!this.v4) return;
    for (const {field,reason} of row.problems) {
      const dish = row.old?.dish_id ?? row.item.dish_id;
      const affected = this.priceIssueScope(row, field, row.old);
      const alreadyReported = this.baseline.issues?.some(i => !i.resolution && i.target.field === field && i.target.dish_id === dish &&
        (affected === undefined || C.canonical(i.target.affected_combination_ids ?? null) === C.canonical(affected)));
      if (!alreadyReported) this.reportIssue(field, reason, row.sectionIndex, row.sourceOrder, dish, affected);
    }
  }

  priceIssueScope(row, field, prior) {
    if (field !== "price_facts" || !this.normalizer.affectedCombinations) return undefined;
    const ids = this.normalizer.affectedCombinations(row.item.ordering, row.problems);
    if (!prior || !ids) return ids;
    // Across calls, bind the same ordered options only after the retry has matched
    // the immutable row. Temporary provider reference strings may change.
    if (row.item.retry_fingerprint !== prior.retry_fingerprint) return null;
    const current = row.item.ordering.combinations, previous = prior.ordering.combinations;
    if (previous.length !== current.length) return null;
    const positions = current.map((c,index) => ids.includes(c.combination_id) ? index : -1).filter(i => i >= 0);
    if (positions.some(i => current[i].original_label !== previous[i].original_label)) return null;
    return positions.map(i => previous[i].combination_id);
  }

  installR0(owner, seq) {
    const r0 = this.normalizer.present(owner, seq);
    owner.value.context = { ...owner.value.context, initial_display_digest: r0.digest, presentation: r0 };
    owner.current = r0;
  }

  pushItemV3(candidate, context_updates = [], assignedGroup = null) {
    const { item, group } = candidate;
    let nextGroupDisplay;
    if (!assignedGroup && !group.current) {
      // r0 may bind this item's ID and options, but never its readonly hash.
      group.members.push(candidate);
      this.installR0(group, item.provenance.event_seq);
      group.members.pop();
    } else if (this.normalizer.needsGroupOptionUpdate?.(group, candidate)) {
      const {context_id, core_digest} = group.value.context;
      const staged = context_updates.find(u => u.context_id === context_id);
      const withCandidate = {...group, members:[...group.members, candidate]};
      nextGroupDisplay = this.normalizer.present(withCandidate, item.provenance.event_seq, {
        previous: group.current, baseline: this.retryV3 ? this.baseline.digest : null, reopen: !!staged,
      });
      if (staged) staged.presentation = nextGroupDisplay;
      else context_updates.push({context_id, core_digest, presentation:nextGroupDisplay});
    }
    const snapshot = assignedGroup ?? group.value;
    item.group_id = snapshot.group_id;
    item.group_anchor = { core_digest: snapshot.context.core_digest, initial_display_digest: snapshot.context.initial_display_digest };
    item.provenance.readonly_item_digest = M.readonlyDigestV3(item);
    M.validateItemV3({ ...item, selections: [] }, this.context.image_id, this.context.preset_id, this.context.result_generation_id);
    const issueList = [];
    if (this.v4) for (const {field,reason} of candidate.problems) {
      const issue = Issues.create(this.issueContext,item.provenance.event_seq,field,reason,candidate.sectionIndex,candidate.sourceOrder,item.dish_id,this.priceIssueScope(candidate,field));
      if (this.problemKeys.has(issue.issue_id)) continue;
      this.problemKeys.add(issue.issue_id);
      issueList.push(issue);
    }
    this.emitV3({ type: "item.complete", event_seq: item.provenance.event_seq, item, group: snapshot, context_updates,
      ...(this.v4 ? {issues:issueList} : {}) });
    // An oversized item and its display update are discarded together.
    if (nextGroupDisplay) group.current = nextGroupDisplay;
    group.members.push(candidate);
    if (this.titleV3) this.titleV3.members.push(candidate);
    this.emitted.set(item.provenance.event_seq, item.provenance.readonly_item_digest);
  }

  closeCompletedV3() {
    if (this.retryV3) return;
    for (const index of this.closedSections) {
      if (this.pending.some(p => !p.consumed && p.sectionIndex === index)) continue;
      const group = this.groups.get(index);
      if (group?.members.length && !this.rejectedV3Sections.has(index)) this.reviseV3(group);
      this.closedSections.delete(index);
    }
  }

  reviseV3(owner, baseline = null) {
    const previous = owner.current;
    if (!previous?.decisions.some(d => d.state !== "keep" || d.coverage.membership_state === "open") ||
        !owner.value.context.clauses.some(c => c.kind !== "text")) return;
    const seq = this.allocate();
    const presentation = this.normalizer.present(owner, seq, { closed: true, previous, baseline });
    const { context_id, core_digest } = owner.value.context;
    this.emitV3({ type: "context.display", event_seq: seq, context_id, core_digest, presentation });
    owner.current = presentation;
  }

  finishV3(providerComplete) {
    const isolatedFailure = this.omittedV3Title || this.rejectedV3Sections.size > 0;
    let valid = false, outputError = isolatedFailure ? (this.v4 ? "MENU_PARTIAL_RESULT" : "INVALID_MENU_V3_FACTS") : null;
    try {
      if (!this.parser.isEnded) this.parser.end();
      this.requireV3(this.v4 ? this.validators.rootEnvelope : this.validRoot, this.root, "ROOT");
      if (C.canonical(JSON.parse(this.text)) !== C.canonical(this.root)) fail("FINAL_CONTENT_MISMATCH");
      const expectedCount = this.root.sections.reduce((n, section) => n + (this.v4 && !Array.isArray(section?.items) ? 0 : section.items.length), 0);
      if (this.pending.length || this.observedV3 !== expectedCount || (!isolatedFailure && this.rowsV3.length !== expectedCount))
        fail("ITEM_COUNT_MISMATCH");
      this.verifyV3References();
      if (!this.retryV3) for (const row of this.rowsV3) {
        const proof = this.emitted.get(row.item.provenance.event_seq);
        if (M.readonlyDigestV3(row.item) !== proof || this.replayedDigestV3(row) !== proof) fail("READONLY_DIGEST_MISMATCH");
      }
      valid = this.v4 || !isolatedFailure;
    } catch (error) {
      outputError ??= error.error_code ?? "INVALID_MODEL_SCHEMA";
      this.diagnose(v3OutputDiagnostic(error, "FINAL"));
    }
    let trusted = !!providerComplete && valid;
    let owners = [...this.groups.values()].filter(g => g.members.length);
    if (this.retryV3) {
      const result = this.finishRetryV3(trusted && !isolatedFailure);
      trusted = result.trusted;
      owners = result.owners;
    }
    if (trusted && (!this.v4 || (!this.problemKeys.size && !this.deferredIssues.size)) && this.titleV3 && (!this.retryV3 || this.emitted.size)) {
      this.reviseV3(this.titleV3, this.retryV3 && this.baseline.menu_title ? this.baseline.digest : null);
    }
    const contexts = [this.titleV3, ...owners].filter(Boolean).map(g => ({ ...g.value.context, presentation: g.current }));
    if (this.v4) this.flushDeferredIssues();
    if (this.v4 && !valid && !isolatedFailure) this.reportIssue("stream","INCOMPLETE_STREAM");
    const outstanding = this.v4 && (this.problemKeys.size || this.baseline.issues?.some(i => !i.resolution && !this.resolvedIssues.has(i.issue_id)));
    if (outstanding) { trusted = false; outputError ||= "MENU_PARTIAL_RESULT"; }
    return { events: this.drain(), returned_complete_count: isolatedFailure ? this.rowsV3.length : this.observedV3, image_complete: trusted,
      json_valid: valid, output_error_code: outputError, context_frontier: M.frontierV3(this.context, contexts),
      adopted_count: null, new_candidate_count: this.emitted.size };
  }

  verifyV3References() {
    // Resolved references must name actual objects in their declared scope.
    // Explicitly unresolved objects stay in the coverage count even if absent.
    const sections = this.root.sections.map((section,index) => this.v4
      ? {...this.projectedSections.get(index).header,items:Array.isArray(section?.items) ? section.items : []} : section);
    const all = new Set(sections.flatMap(section => section.items.map(item => item?.source_ref)));
    const verify = (clauses, refs) => {
      for (const clause of clauses) for (const ref of clause.scope.subject_refs) {
        if (!refs.has(ref)) fail("INVALID_MODEL_SCOPE");
      }
    };
    const title = this.v4 ? this.projectedTitle.header : this.root.menu_title;
    if (title) {
      try { verify(title.clauses, all); }
      catch (error) { this.progress?.titleFailure("TITLE_SCOPE"); throw error; }
    }
    for (const section of sections) verify(section.clauses, new Set(section.items.map(i => i?.source_ref)));
  }

  replayedDigestV3(row) {
    const finalizedSection = this.root.sections[row.sectionIndex];
    const replayGroup = this.normalizer.createContext(this.context, this.v4 ? this.projectedSections.get(row.sectionIndex).header : finalizedSection, row.group.value.origin.event_seq, row.group.value.order_key);
    const replayTitle = this.titleV3 ? this.normalizer.createContext(this.context, this.v4 ? this.projectedTitle.header : this.root.menu_title, this.titleV3.value.origin.event_seq) : null;
    const raw = finalizedSection.items[row.sourceOrder];
    const projection = this.v4 ? this.normalizer.project(raw,this.validators.fields) : {row:raw};
    if (this.v4) this.normalizer.applyDependencies(projection,[...this.projectedTitle.dependencies,...this.projectedSections.get(row.sectionIndex).dependencies],this.verifiedPositions,row.sectionIndex,row.sourceOrder);
    const { item } = this.normalizer.normalizeItem(this.context, projection.row, replayGroup, replayTitle,
      row.item.provenance.event_seq, row.item.order_key, projection.problems,[row.sectionIndex,row.sourceOrder]);
    if (item.group_anchor.core_digest !== row.item.group_anchor.core_digest) fail("FINAL_CONTENT_MISMATCH");
    item.group_anchor.initial_display_digest = row.group.value.context.initial_display_digest;
    return M.readonlyDigestV3(item);
  }

  // New printed evidence is owned by the revision. Never silently replace
  // a previously certified clause when restoring a damaged public term.
  certifiedClauses(owner) {
    const clauses = owner.value.context.clauses;
    const refs = list => list.map(ref=>this.verifiedPositions.get(ref) ?? ref);
    const details = clauses.map(c=>[c.chinese,refs(c.scope.subject_refs),refs(c.scope.unresolved_source_refs),
      c.option_groups.map(g=>[g.chinese_label,g.options.map(o=>o.chinese_label)])]);
    return C.hash([clauseSignatures(clauses),details]);
  }

  repairOwner(old, fresh, ownerField, section) {
    if (!fresh) return old ? undefined : null;
    const history = (this.baseline.issues ?? []).filter(i=>i.target.section===section && i.target.field.startsWith(ownerField+"_"));
    const revisions = history.filter(i=>i.resolution?.value?.clauses_digest);
    if (revisions.length) {
      const expected = this.certifiedClauses(fresh);
      if (revisions.every(i=>i.resolution.value.clauses_digest===expected)) return fresh;
      return undefined;
    }
    if (old && retryClauseMap({value:old},fresh)) return {...fresh,value:old};
    const damaged = new Set((this.baseline.issues ?? []).filter(i=>!i.resolution && i.target.section===section)
      .map(i=>i.target.field).filter(f=>f===ownerField || f.startsWith(ownerField+"_")));
    if (!damaged.size) return undefined;
    const prior = old?.context.clauses ?? [], kept = [];
    for (const c of fresh.value.context.clauses) {
      const prev=prior[kept.length];
      if (prev && prev.kind===c.kind && prev.original===c.original) kept.push(c);
      else if (!damaged.has(ownerField+"_terms") && !damaged.has(ownerField+"_"+(c.kind==="text"?"note":c.kind))) return undefined;
    }
    if (old && (kept.length!==prior.length || !retryClauseMap({value:old},{value:{context:{clauses:kept}}}))) return undefined;
    return fresh;
  }

  // Reprice or restore choices only when there is a unique independent printed
  // anchor, the same source position and unchanged group clauses. Never match a
  // temporary model reference. Existing selectable combinations keep their IDs.
  prepareOrderingRepairs(keys) {
    const groups = new Map(this.baseline.groups.map(g=>[g.group_id,g]));
    const norm = M.normalizedOriginal;
    for (const old of this.baseline.items) {
      const issues = this.baseline.issues?.filter(i => i.target.dish_id === old.dish_id && Issues.economic.includes(i.target.field)) ?? [];
      if (!issues.length) continue;
      const optionsDamaged = issues.some(i=>["combination_rule","option_groups"].includes(i.target.field));
      const anchor = item => {
        const local = item.source_evidence.filter(e=>e.context_id===null).flatMap(e=>e.price_facts.map(f=>norm(f.raw_text)));
        const extra = optionsDamaged ? local : item.ordering.option_groups.flatMap(g=>[norm(g.original_label),...g.options.map(o=>norm(o.original_label))]);
        if (!item.original_spec_text && !extra.length) return null;
        return C.canonical([norm(item.original_name),norm(item.original_spec_text),extra]);
      };
      const signature = anchor(old), priorGroup = groups.get(old.group_id);
      if (!signature || this.baseline.items.filter(i=>i.group_id===old.group_id && anchor(i)===signature).length!==1) continue;
      const candidates = this.rowsV3.filter(r=>norm(r.group.value.original_title)===norm(priorGroup.original_title) && anchor(r.item)===signature);
      if (candidates.length!==1) continue;
      const row=candidates[0];
      if (keys.has(row) || issues.some(i=>i.target.section!==row.sectionIndex || i.target.index!==row.sourceOrder) ||
          row.problems.some(p=>Issues.economic.includes(p.field))) continue;
      const group=this.repairOwner(priorGroup,row.group,"section",row.sectionIndex);
      const title=this.repairOwner(this.baseline.menu_title,this.titleV3,"menu_title",null);
      if (!group || title===undefined) continue;
      const ctx={...this.context,call_id:old.provenance.call_id};
      const normalized=this.normalizer.normalizeItem(ctx,row.source,group,
        title,old.provenance.event_seq,old.order_key,[],old.provenance.source_position).item;
      const next=normalized.ordering, combos=new Map(next.combinations.map(c=>[c.combination_id,c]));
      if (!combos.size || (!optionsDamaged && combos.size!==old.ordering.combinations.length)) continue;
      const priceIssues = issues.filter(i => i.target.field === "price_facts");
      const scopedPrices = priceIssues.flatMap(i => i.target.affected_combination_ids ?? []);
      const affected = scopedPrices.length ? new Set(scopedPrices) : null;
      const repairTax = issues.some(i => i.target.field === "tax_basis");
      // Restoring option structure cannot silently price an additional combination.
      if (affected && optionsDamaged) {
        const priorIDs = new Set(old.ordering.combinations.map(c => c.combination_id));
        if (next.combinations.some(c => !priorIDs.has(c.combination_id) &&
            (c.original_price.kind !== "unknown" || c.original_price.raw_text !== null))) continue;
      }
      const compatible=old.ordering.combinations.every(c=>{
        const n=combos.get(c.combination_id);
        if (!n || c.original_label!==n.original_label || C.canonical(c.option_ids)!==C.canonical(n.option_ids)) return false;
        const before=c.original_price, after=n.original_price;
        if (affected && !affected.has(c.combination_id)) {
          // A separate tax issue can clarify the basis on an existing amount only.
          const correctedTax = repairTax && before.kind === "fixed" && before.tax_basis === "unknown";
          return C.canonical(before) === C.canonical(correctedTax ? {...after, tax_basis:before.tax_basis} : after);
        }
        return before.kind!=="fixed" || (after.kind==="fixed" && before.amount===after.amount && before.printed_currency===after.printed_currency &&
          (before.tax_basis==="unknown" || before.tax_basis===after.tax_basis));
      });
      if (!compatible || priceIssues.some(i => (i.target.affected_combination_ids ?? [...combos.keys()])
          .some(id => combos.get(id)?.original_price.kind !== "fixed"))) continue;
      if (repairTax) {
        // An unaffected, genuinely unprinted price has no tax basis to repair.
        const prices = next.combinations.map(c => c.original_price).filter(p => !affected || p.kind !== "unknown" || p.raw_text !== null);
        if (!prices.length || prices.some(p => p.tax_basis === "unknown")) continue;
      }
      const patch={ordering:next,source_evidence:normalized.source_evidence};
      if (Buffer.byteLength(JSON.stringify(patch)) > Rules.EVENT_BYTES - 4096) continue;
      // A certified ordering stays immutable. Across calls the source context and clause IDs
      // are freshly issued, whereas the printed terms and their meaning must match.
      const semanticPatch = p => C.canonical([p.ordering,p.source_evidence.map(({context_id,clause_id,...fact}) =>
        [context_id===null,clause_id===null,fact])]);
      const prior = issues.find(i=>i.resolution)?.resolution.value;
      if (prior && semanticPatch(prior)!==semanticPatch(patch)) continue;
      keys.set(row,old.retry_fingerprint);
      row.repairedOrdering=prior ?? patch;
    }
  }

  finishRetryV3(trusted) {
    const baseline = this.baseline;
    const repairKeys = new Map();
    if (this.v4 && trusted && baseline.verified) {
      this.prepareOrderingRepairs(repairKeys);
      const damaged = new Set((baseline.issues ?? []).filter(i => Issues.contextField(i.target.field)).map(i => i.target.section));
      const ordering = item => C.canonical(item.ordering.combinations.map(c=>[c.original_label,c.chinese_label,c.original_price]));
      const printedAnchor = item => {
        const ownPrices = item.source_evidence.filter(e=>e.context_id===null).flatMap(e=>e.price_facts.map(f=>f.raw_text));
        const axes = item.ordering.option_groups.map(g=>[g.original_label,g.options.map(o=>o.original_label)]);
        if (!item.original_spec_text && !ownPrices.length && !axes.length) return null;
        return C.canonical([item.original_name,item.original_spec_text,ownPrices,axes]);
      };
      for (const row of this.rowsV3) {
        if ((!damaged.has(row.sectionIndex) && !damaged.has(null)) || repairKeys.has(row)) continue;
        const anchor = printedAnchor(row.item);
        if (!anchor || this.rowsV3.filter(r=>printedAnchor(r.item)===anchor).length !== 1) continue;
        const olds = baseline.items.filter(i=>printedAnchor(i)===anchor);
        if (olds.length !== 1 || C.canonical(olds[0].provenance.source_position)!==C.canonical([row.sectionIndex,row.sourceOrder])) continue;
        const group = baseline.groups.find(g=>g.group_id===olds[0].group_id);
        if (!group || ordering(olds[0])!==ordering(row.item) || group.original_title && group.original_title!==row.group.value.original_title) continue;
        if (this.repairOwner(group,row.group,"section",row.sectionIndex) && this.repairOwner(baseline.menu_title,this.titleV3,"menu_title",null)!==undefined)
          repairKeys.set(row,olds[0].retry_fingerprint);
      }
    }
    const { groups, allMatched } = R.matchRetryV3(this.rowsV3, baseline, this.context, trusted,
      row => repairKeys.get(row) ?? row.item.retry_fingerprint);
    if (this.v4) {
      const certified = new Set((baseline.issues ?? []).filter(i => i.resolution && Issues.economic.includes(i.target.field)).map(i=>i.target.dish_id));
      for (const row of this.rowsV3) if (row.old && certified.has(row.old.dish_id) && !row.repairedOrdering) row.reason = "AMBIGUOUS_OLD_ROW";
    }
    const oldOwners = new Map(baseline.groups.map(value => [value.group_id, retryOwner(value, this.context, baseline.items)]));
    const priorTitle = baseline.menu_title ? retryOwner(baseline.menu_title, this.context, baseline.items, true) : null;
    const newTitle = this.titleV3;
    for (const row of this.rowsV3) {
      if (!row.old || row.reason) continue;
      if (row.repairedOrdering) continue;
      addRetryResolution(oldOwners.get(row.old.group_id), row, row.group);
      if (priorTitle && newTitle) addRetryResolution(priorTitle, row, newTitle);
    }
    if (this.preserveMetaV3) this.titleV3 = priorTitle;
    const failedContexts = new Set();
    for (const row of this.rowsV3) {
      if (row.reason || row.old) continue;
      const old = groups.get(row.sectionIndex);
      if ((old && !rebindRetryContext(row, oldOwners.get(old.group_id), row.group)) ||
          (this.preserveMetaV3 && newTitle && (priorTitle
            ? !rebindRetryContext(row, priorTitle, newTitle)
            : row.item.source_evidence.some(e => e.context_id === newTitle.value.context.context_id)))) {
        row.reason = "AMBIGUOUS_GROUP";
        if (old) failedContexts.add(old.group_id);
      }
    }
    if (baseline.unknownMembership || !allMatched || this.rowsV3.some(r => r.reason) || !baseline.digest) for (const row of this.rowsV3) {
      if (!row.old) row.reason ||= "AMBIGUOUS_OLD_ROW";
    }
    for (const row of this.rowsV3) {
      const p = row.item.provenance;
      if (row.reason || row.old) {
        const returned_item_digest = M.readonlyDigestV3(row.item);
        this.emitV3(row.reason ? { type: "item.unresolved", event_seq: p.event_seq, reason_code: row.reason, returned_item_digest, group_id: row.group.value.group_id }
          : { type: "item.duplicate", event_seq: p.event_seq, matched_existing_dish_id: row.old.dish_id,
            matched_existing_readonly_digest: row.old.provenance.readonly_item_digest, returned_item_digest, group_id: row.old.group_id });
        continue;
      }
      const old = groups.get(row.sectionIndex);
      const assigned = old && oldOwners.get(old.group_id);
      const reopen = [assigned, priorTitle].filter(owner => owner?.current.decisions.some(d => d.coverage.membership_state === "closed"));
      const updates = reopen.map(owner => {
        const { context_id, core_digest } = owner.value.context;
        const presentation = this.normalizer.present(owner, p.event_seq, { previous: owner.current, baseline: baseline.digest, reopen: true });
        return { context_id, core_digest, presentation };
      });
      if (assigned) row.group = assigned;
      this.pushItemV3(row, updates, assigned?.value ?? null);
      reopen.forEach((owner, i) => { owner.current = updates[i].presentation; });
    }
    trusted &&= allMatched && !baseline.unknownMembership && !this.rowsV3.some(row => row.reason);
    if (trusted && this.emitted.size) for (const owner of oldOwners.values()) {
      if (!failedContexts.has(owner.value.group_id) && owner.members.some(m => m.item.provenance.call_id === this.context.call_id))
        this.reviseV3(owner, baseline.digest);
    }
    if (this.v4) for (const row of this.rowsV3) {
      if (row.reason) {
        this.reportIssue("item", "INVALID_REFERENCE", row.sectionIndex, row.sourceOrder);
        continue;
      }
      if (row.old) this.reportRowIssues(row);
      if (!trusted || !allMatched || !baseline.verified || !row.old) continue;
      // Require an ordered unique match plus printed evidence beyond the dish name.
      if (!row.old.original_spec_text && !row.old.source_evidence.length && !row.old.ordering.option_groups.length) continue;
      for (const issue of baseline.issues ?? []) {
        const {field,dish_id} = issue.target;
        if (issue.resolution || dish_id !== row.old.dish_id || row.problems.some(p => p.field === field)) continue;
        const value = Issues.economic.includes(field) ? row.repairedOrdering : Issues.repairable.includes(field) ? row.item[field] : null;
        if (!value) continue;
        const event_seq = this.allocate();
        const resolution = { call_id:this.context.call_id,rule_bundle_id:this.bundle.id,event_seq,
          baseline_digest:baseline.digest,readonly_digest:row.old.provenance.readonly_item_digest,field,value };
        this.emitV3({type:"issue.resolved",event_seq,issue_id:issue.issue_id,resolution});
        this.resolvedIssues.add(issue.issue_id);
      }
    }
    const positionsMatch = !this.v4 || this.rowsV3.every(row => !row.old || C.canonical(row.old.provenance.source_position) === C.canonical([row.sectionIndex,row.sourceOrder]));
    if (this.v4 && trusted && allMatched && positionsMatch && baseline.verified) {
      for (const issue of baseline.issues ?? []) {
        const {field,section,index} = issue.target;
        if (issue.resolution || !Issues.nonRowField(field) || this.currentProblems.has(C.canonical([field,section,index,null]))) continue;
        let value;
        if (field === "stream") { if (this.currentProblems.size || this.problemKeys.size || this.deferredIssues.size) continue; value = true; }
        else if (field === "currency_evidence") value = this.freshCurrency?.length ? this.freshCurrency : null;
        else if (field === "item") {
          const recovered = this.rowsV3.find(row => row.sectionIndex === section && row.sourceOrder === index);
          if (recovered && !recovered.old && this.emitted.has(recovered.item.provenance.event_seq)) value = recovered.item.dish_id;
        } else {
          const projection = section === null ? this.projectedTitle : this.projectedSections.get(section);
          if (!projection?.header || projection.fields.includes(field)) continue;
          const h = projection.header, owner = section === null ? "menu_title" : "section";
          if (field === owner || field===owner+"_original" || field===owner+"_chinese") {
            value = {original:field.endsWith("_chinese") ? null : h.original ?? h.original_title ?? null,
              chinese:field.endsWith("_original") ? null : h.chinese ?? h.chinese_title ?? null};
            if (!value.original && !value.chinese) continue;
          }
          else {
            const kind = field.slice(owner.length+1);
            const producer = section === null ? newTitle : this.groups.get(section);
            if (!producer) continue;
            const previous = section === null ? priorTitle?.value : groups.get(section);
            const rows = this.rowsV3.filter(r=>section===null || r.sectionIndex===section);
            const members = rows.map(r=>({...r,item:{...r.item,provenance:{...r.item.provenance,readonly_item_digest:M.readonlyDigestV3(r.item)}}}));
            const presentation = this.normalizer.present({...producer,members},1,{closed:true});
            const pending = baseline.issues.some(i=>!i.resolution && !this.resolvedIssues.has(i.issue_id) && Issues.economic.includes(i.target.field) && (section===null || i.target.section===section));
            const relevant = producer.value.context.clauses.filter(c => (kind==="terms" || c.kind===(kind==="note" ? "text" : kind))
              && !previous?.context.clauses.some(old=>old.kind===c.kind && old.original===c.original && old.chinese===c.chinese));
            if (!relevant.length) continue;
            const clauses = relevant.filter(c=>pending || !presentation.decisions.some(d=>d.clause_id===c.clause_id && d.state==="relocated"));
            const printed = key => clauses.map(c=>c[key]).filter(Boolean).join("\n") || null;
            value = {original:printed("original"),chinese:printed("chinese"),clauses_digest:this.certifiedClauses(producer)};
          }
          if ((!value.original && !value.chinese && field === owner) || [value.original,value.chinese].some(s=>s && Buffer.byteLength(s)>2048)) continue;
        }
        if (!value) continue;
        const event_seq=this.allocate();
        this.emitV3({type:"issue.resolved",event_seq,issue_id:issue.issue_id,resolution:{
          call_id:this.context.call_id,rule_bundle_id:this.bundle.id,event_seq,baseline_digest:baseline.digest,
          readonly_digest:null,field,value
        }});
        this.resolvedIssues.add(issue.issue_id);
      }
    }
    const fresh = [...this.groups.values()].filter(g => g.members.length);
    if (trusted) fresh.forEach(owner => this.reviseV3(owner));
    return { trusted, owners: [...oldOwners.values(), ...fresh] };
  }

  diagnose(value) { this.validationDiagnostic ||= Object.freeze(value); }
  flush() {
    if (Object.hasOwn(this.meta, "menu_title") && Object.hasOwn(this.meta, "currency_evidence") && !this.metaSent) {
      if (!this.validTitle(this.meta.menu_title)) { this.diagnose(schemaDiagnostic(this.validTitle.errors, "METADATA")); fail("INVALID_MODEL_METADATA"); }
      if (!validCurrency(this.meta.currency_evidence)) { this.diagnose(schemaDiagnostic(validCurrency.errors, "METADATA")); fail("INVALID_MODEL_METADATA"); }
      if (this.v2 && this.meta.menu_title !== null) M.descriptions(this.meta.menu_title);
      if (this.meta.menu_title !== null && [this.meta.menu_title.original,this.meta.menu_title.chinese].some(v => v !== null && (!v.trim() || v !== v.trim()))) {
        this.diagnose({ stage: "METADATA", category: "VALUE_CONSTRAINT" }); fail("INVALID_MODEL_METADATA");
      }
      this.events.push({ type: "meta.complete", event_seq: this.allocate(), ...structuredClone(this.meta) }); this.metaSent = true;
    }
    if (!this.metaSent || this.baseline.items.length || this.baseline.unknownMembership) return;
    // Preserve model order even when headers arrive out of order.
    while (this.pending.length) {
      const p = this.pending[0], h = p.header;
      if (["original_title","chinese_title",...(this.v2 ? M.descriptionKeys:[])].some(k=>!Object.hasOwn(h,k))) break;
      p.row.event_seq ??= this.allocate();
      const section = { original_title: h.original_title, chinese_title: h.chinese_title, ...(this.v2 ? Object.fromEntries(M.descriptionKeys.map(k=>[k,h[k]])):{}), items: [p.row] };
      let e;
      try { e = R.classify({ context: this.context, sections: [section] }).events[0]; }
      catch (error) { this.diagnose({ stage: "SECTION", category: "VALUE_CONSTRAINT" }); throw error; }
      if (!this.groups.has(p.sectionIndex)) this.groups.set(p.sectionIndex, { ...e.group, order_key: this.groups.size });
      e.group = this.groups.get(p.sectionIndex); e.item.group_id = e.group.group_id; e.item.order_key = p.itemIndex;
      e.item.provenance.readonly_item_digest = M.readonlyDigest(e.item);
      this.emitted.set(p.row.event_seq, e.item.provenance.readonly_item_digest); this.events.push(e); this.pending.shift();
    }
  }
  accountDelta(delta) {
    if (typeof delta !== "string") fail("INVALID_PROVIDER_DELTA");
    this.bytes += Buffer.byteLength(delta); if (this.bytes > 2 * 1024 * 1024) fail("OUTPUT_LIMIT");
  }
  write(delta) {
    this.accountDelta(delta);
    this.text += delta;
    try { this.parser.write(delta); } catch (e) {
      if (this.v3) {
        const diagnostic = v3OutputDiagnostic(e, "MODEL_OUTPUT");
        this.diagnose(diagnostic);
        if (!e.error_code && diagnostic.category !== "JSON_SYNTAX") throw e;
      } else this.diagnose({ stage: "JSON", category: e.error_code === "DUPLICATE_JSON_KEY" ? "DUPLICATE_KEY" : "JSON_SYNTAX" });
      fail(e.error_code || "INVALID_MODEL_JSON");
    }
    return this.drain();
  }
  drain() { return this.events.splice(0); }
  finish(providerComplete) {
    if (this.v3) return this.finishV3(providerComplete);
    let valid = false, outputError = null;
    try {
      if (!this.parser.isEnded) this.parser.end();
      const syntax = JSON.parse(this.text);
      valid = this.validRoot(this.root);
      if (!valid) this.diagnose(schemaDiagnostic(this.validRoot.errors, "ROOT"));
      else if (C.canonical(syntax) !== C.canonical(this.root)) {
        valid = false; this.diagnose({ stage: "FINAL", category: "FINAL_CONTENT_MISMATCH" });
      }
      if (!valid) outputError = "INVALID_MODEL_SCHEMA";
    } catch (_) { valid = false; this.diagnose({ stage: "JSON", category: "JSON_SYNTAX" }); /* existing incomplete/error contract unchanged */ }
    if (valid) {
      const flat = this.root.sections.flatMap(s => s.items);
      if (flat.length !== this.sections.reduce((n, s) => n + s.items.length, 0)) { valid = false; this.diagnose({ stage: "FINAL", category: "ITEM_COUNT_MISMATCH" }); }
      for (const s of this.root.sections) for (const item of s.items) { try { M.money((this.tax ? withTaxAssessment(item) : item).original_price); } catch (_) { valid = false; this.diagnose({ stage: "ITEM", category: "MONEY_INVALID" }); } }
    }
    if (this.baseline.items.length || this.baseline.unknownMembership) {
      // Only retry_image may wait for the trusted terminal to classify globally.
      const sections = this.sections.filter(Boolean).map(s => ({ ...s, original_title: s.original_title ?? null, chinese_title: s.chinese_title ?? null }));
      for (const s of sections) for (const row of s.items) row.event_seq ??= this.allocate();
      const result = R.classify({ context: this.context, sections, baseline: this.baseline, providerComplete: !!providerComplete && valid, verifiedBaseline: this.baseline.verified === true });
      if (this.baseline.unknownMembership) {
        result.events = result.events.map(e => e.type === "item.complete" ? { type: "item.unresolved", event_seq: e.event_seq,
          reason_code: "AMBIGUOUS_OLD_ROW", returned_item_digest: e.item.provenance.readonly_item_digest } : e);
        result.image_complete = false;
      }
      this.events.push(...result.events); return { ...result, events: this.drain(), json_valid: valid, output_error_code: outputError };
    }
    this.flush();
    const observed = this.sections.reduce((n, s) => n + s.items.length, 0);
    // Compare every emitted readonly value to the final classification. Positions
    // are excluded; the immutable section origin/group is retained.
    if (valid) for (const [si, s] of this.sections.entries()) for (const raw of s.items) {
      const e = R.classify({ context: this.context, sections: [{ ...s, items: [raw] }] }).events[0];
      e.item.group_id = this.groups.get(si)?.group_id ?? e.item.group_id;
      if (this.emitted.get(raw.event_seq) !== M.readonlyDigest(e.item)) { valid = false; this.diagnose({ stage: "FINAL", category: "READONLY_DIGEST_MISMATCH" }); }
    }
    return { events: this.drain(), returned_complete_count: observed, image_complete: !!providerComplete && valid && this.pending.length === 0,
      json_valid: valid, output_error_code: outputError, adopted_count: null };
  }
}
// Pure serialization for the shared producer fixture. Transport and durable
// proof admission are owned by WP02.
function serializeV3(envelope, event, registry = Rules.registry) {
  const bundle = registry.resolveBundle(envelope.rule_bundle_id);
  const { type, item, group, ...fields } = event;
  const body = { type, data: { ...envelope, protocol: bundle.manifest.stream, ...item, ...fields,
    ...(item ? { group, readonly_item_digest: item.provenance.readonly_item_digest,
      recognition_basis: item.provenance.recognition_basis, independent_image_evidence: item.provenance.independent_image_evidence } : {}) } };
  if (type !== "projection.patch" && Buffer.byteLength(JSON.stringify(body)) > Rules.EVENT_BYTES) fail("MENU_EVENT_TOO_LARGE");
  return body;
}

module.exports = { serializeV3, MenuOutput, schema, schemaV2, SYSTEM_PROMPT, SYSTEM_PROMPT_V2, SYSTEM_PROMPT_V2_TAX, SYSTEM_PROMPT_V2_NOTES, itemSchema };
