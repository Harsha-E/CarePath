/**
 * Deterministic-first semantic room classifier.
 * Uses label keywords, room codes, source layer names, canonical space.type,
 * and floor-area geometry context. Always assigns confidence + evidence and
 * flags uncertain classifications for human confirmation.
 */

import type { Space } from "../../../../../contracts/ts/index.ts";
import type { RoomClassification, RoomSemanticCategory } from "./types.ts";

interface KeywordRule {
  category: RoomSemanticCategory;
  patterns: RegExp[];
  confidence: number;
  label: string;
}

const KEYWORD_RULES: KeywordRule[] = [
  { category: "icu", patterns: [/\bicu\b/i, /intensive\s*care/i, /\bmicu\b/i, /\bsicu\b/i, /\bccu\b/i], confidence: 0.94, label: "ICU keyword" },
  { category: "operating_theatre", patterns: [/\bot\b/i, /operat(ing|ion)\s*(theatre|theater|room)/i, /\bsurgery\b/i, /\bsurgical\b/i], confidence: 0.93, label: "Operating theatre keyword" },
  { category: "emergency_room", patterns: [/\ber\b/i, /emergency/i, /casualty/i, /trauma/i, /triage/i], confidence: 0.92, label: "Emergency keyword" },
  { category: "isolation_room", patterns: [/isolation/i, /negative\s*pressure/i, /quarantine/i], confidence: 0.91, label: "Isolation keyword" },
  { category: "recovery_room", patterns: [/recovery/i, /post[\s-]*op/i, /\bpacu\b/i], confidence: 0.9, label: "Recovery keyword" },
  { category: "radiology", patterns: [/radiology/i, /x[\s-]*ray/i, /\bmri\b/i, /\bct\s*scan/i, /ct[\s-]*room/i], confidence: 0.92, label: "Radiology keyword" },
  { category: "imaging_room", patterns: [/imaging/i, /ultrasound/i, /sonograph/i, /mammograph/i], confidence: 0.9, label: "Imaging keyword" },
  { category: "pharmacy", patterns: [/pharmacy/i, /dispensary/i, /chemist/i], confidence: 0.94, label: "Pharmacy keyword" },
  { category: "blood_collection", patterns: [/blood/i, /phlebotomy/i, /sample\s*collection/i], confidence: 0.9, label: "Blood collection keyword" },
  { category: "laboratory", patterns: [/\blab\b/i, /laboratory/i, /pathology/i, /biochem/i, /microbiol/i], confidence: 0.92, label: "Laboratory keyword" },
  { category: "sterilization_room", patterns: [/steriliz/i, /\bcssd\b/i, /autoclave/i], confidence: 0.9, label: "Sterilization keyword" },
  { category: "nursing_station", patterns: [/nurs(e|ing)\s*station/i, /nurse\s*desk/i, /duty\s*station/i], confidence: 0.92, label: "Nursing station keyword" },
  { category: "medical_storage", patterns: [/med(ical)?\s*store/i, /drug\s*store/i, /supply\s*room/i, /\bstorage\b/i, /linen/i], confidence: 0.85, label: "Medical storage keyword" },
  { category: "consultation_room", patterns: [/consult/i, /\bopd\b/i, /cardio/i, /ortho/i, /neuro/i, /pediat/i, /clinic/i, /doctor/i], confidence: 0.86, label: "Consultation/OPD keyword" },
  { category: "examination_room", patterns: [/exam(ination)?/i, /check[\s-]*up/i, /screening/i, /procedure/i], confidence: 0.86, label: "Examination keyword" },
  { category: "private_patient_room", patterns: [/private\s*(room|suite|ward)/i, /\bdeluxe\b/i, /\bvip\b/i, /single\s*bed/i], confidence: 0.88, label: "Private patient room keyword" },
  { category: "general_ward", patterns: [/\bward\b/i, /inpatient/i, /patient\s*room/i, /\bbed\b/i], confidence: 0.84, label: "General ward keyword" },
  { category: "registration", patterns: [/registration/i, /billing/i, /admission/i, /check[\s-]*in/i], confidence: 0.88, label: "Registration keyword" },
  { category: "reception", patterns: [/reception/i, /help\s*desk/i, /front\s*desk/i, /enquiry/i, /inquiry/i], confidence: 0.9, label: "Reception keyword" },
  { category: "waiting_area", patterns: [/waiting/i, /lounge/i, /seating/i], confidence: 0.9, label: "Waiting keyword" },
  { category: "cafeteria", patterns: [/cafeteria/i, /canteen/i, /cafe/i, /dining/i, /food/i], confidence: 0.91, label: "Cafeteria keyword" },
  { category: "public_restroom", patterns: [/restroom/i, /toilet/i, /washroom/i, /\bwc\b/i, /lavatory/i, /bath/i], confidence: 0.93, label: "Restroom keyword" },
  { category: "electrical_room", patterns: [/electric/i, /ups\b/i, /transformer/i, /generator/i, /server/i, /\bmep\b/i], confidence: 0.89, label: "Electrical/MEP keyword" },
  { category: "housekeeping", patterns: [/housekeep/i, /janitor/i, /cleaner/i, /waste/i], confidence: 0.88, label: "Housekeeping keyword" },
  { category: "equipment_room", patterns: [/equipment/i, /ahu\b/i, /hvac/i, /pump/i, /manifold/i], confidence: 0.86, label: "Equipment room keyword" },
  { category: "utility_room", patterns: [/utility/i, /sluice/i, /pantry/i, /store/i], confidence: 0.8, label: "Utility keyword" },
  { category: "staff_room", patterns: [/staff/i, /break\s*room/i, /locker/i, /changing/i, /on[\s-]*call/i], confidence: 0.86, label: "Staff room keyword" },
  { category: "admin_office", patterns: [/office/i, /admin/i, /director/i, /manager/i, /records/i, /conference/i, /meeting/i], confidence: 0.86, label: "Admin office keyword" },
];

export function polygonAreaM2(ring: Array<[number, number]>): number {
  if (ring.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

export function classifySpace(space: Space): RoomClassification {
  const evidence: string[] = [];

  // Structural/circulation types come straight from canonical SpaceType.
  if (space.type === "elevator_shaft") {
    return { spaceId: space.id, category: "elevator_shaft", confidence: 0.99, evidence: ["canonical type: elevator_shaft"], needsReview: false, source: "space_type" };
  }
  if (space.type === "stairwell") {
    return { spaceId: space.id, category: "stairwell", confidence: 0.99, evidence: ["canonical type: stairwell"], needsReview: false, source: "space_type" };
  }
  if (space.type === "ramp") {
    return { spaceId: space.id, category: "ramp", confidence: 0.99, evidence: ["canonical type: ramp"], needsReview: false, source: "space_type" };
  }
  if (space.type === "outdoor") {
    return { spaceId: space.id, category: "outdoor", confidence: 0.95, evidence: ["canonical type: outdoor"], needsReview: false, source: "space_type" };
  }
  if (space.type === "corridor") {
    return { spaceId: space.id, category: "corridor", confidence: 0.96, evidence: ["canonical type: corridor"], needsReview: false, source: "space_type" };
  }
  if (space.type === "restroom") {
    return { spaceId: space.id, category: "public_restroom", confidence: 0.95, evidence: ["canonical type: restroom"], needsReview: false, source: "space_type" };
  }
  if (space.type === "restricted") {
    return { spaceId: space.id, category: "restricted_area", confidence: 0.85, evidence: ["canonical type: restricted"], needsReview: true, source: "space_type" };
  }

  // Combine searchable evidence text (label + room_code + source_layer).
  const haystack = [space.name, space.room_code ?? "", space.provenance?.source_layer ?? ""].join(" ");
  for (const rule of KEYWORD_RULES) {
    if (rule.patterns.some((p) => p.test(haystack))) {
      evidence.push(`${rule.label} matched "${space.name}"`);
      if (space.provenance?.source_layer) {
        evidence.push(`source layer: ${space.provenance.source_layer}`);
      }
      return {
        spaceId: space.id,
        category: rule.category,
        confidence: rule.confidence,
        evidence,
        needsReview: rule.confidence < 0.78,
        source: "label",
      };
    }
  }

  // Canonical lobby / waiting / service fallback.
  if (space.type === "lobby") {
    return { spaceId: space.id, category: "lobby", confidence: 0.88, evidence: ["canonical type: lobby"], needsReview: false, source: "space_type" };
  }
  if (space.type === "waiting") {
    return { spaceId: space.id, category: "waiting_area", confidence: 0.88, evidence: ["canonical type: waiting"], needsReview: false, source: "space_type" };
  }
  if (space.type === "service") {
    return { spaceId: space.id, category: "utility_room", confidence: 0.65, evidence: ["canonical type: service (subtype unspecified)"], needsReview: true, source: "space_type" };
  }

  // Geometry context hint for unnamed rooms (never assert a clinical specialty without evidence).
  const area = space.polygon[0] ? polygonAreaM2(space.polygon[0]) : 0;
  evidence.push(`no semantic keyword match for "${space.name}"`);
  evidence.push(`floor area: ${area.toFixed(1)} m²`);
  return {
    spaceId: space.id,
    category: "generic_room",
    confidence: area > 0 ? 0.42 : 0.25,
    evidence,
    needsReview: true,
    source: "fallback",
  };
}

export function classifyFloorSpaces(spaces: Space[]): Map<string, RoomClassification> {
  const out = new Map<string, RoomClassification>();
  for (const s of spaces) {
    out.set(s.id, classifySpace(s));
  }
  return out;
}
