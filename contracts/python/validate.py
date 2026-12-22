"""Validate canonical fixtures against v1.0.0 JSON Schemas, checksums, and publish-gate rules."""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

from jsonschema import Draft202012Validator
from referencing import Registry, Resource

ROOT = Path(__file__).resolve().parents[2]
SCHEMA_DIR = ROOT / "contracts" / "v1"


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def build_registry() -> tuple[Registry, dict[str, dict]]:
    resources = []
    schemas: dict[str, dict] = {}
    for schema_file in SCHEMA_DIR.glob("*.schema.json"):
        data = load_json(schema_file)
        schemas[schema_file.name] = data
        resources.append((data["$id"], Resource.from_contents(data)))
    return Registry().with_resources(resources), schemas


def validate_manifest_checksums(bundle_dir: Path, manifest: dict) -> list[str]:
    errors: list[str] = []
    for key, entry in manifest["files"].items():
        file_path = bundle_dir / entry["path"]
        if not file_path.exists():
            errors.append(f"Manifest file '{key}' missing at '{entry['path']}'")
            continue
        raw = file_path.read_bytes()
        sha = hashlib.sha256(raw).hexdigest()
        if len(raw) != entry["size_bytes"]:
            errors.append(f"Manifest '{key}' size mismatch: expected {entry['size_bytes']}, got {len(raw)}")
        if sha != entry["sha256"]:
            errors.append(f"Manifest '{key}' sha256 mismatch")
    return errors


def validate_references(
    manifest: dict, facility: dict, nav_graph: dict, qr_anchors: dict, search_index: dict
) -> list[str]:
    errors: list[str] = []
    if manifest["tenant_id"] != facility["tenant_id"]:
        errors.append("tenant_id mismatch between manifest and facility")
    if len({manifest["facility_id"], facility["facility_id"], nav_graph["facility_id"], qr_anchors["facility_id"], search_index["facility_id"]}) > 1:
        errors.append("facility_id mismatch across bundle files")
    if len({manifest["version_id"], facility["version_id"], nav_graph["version_id"], qr_anchors["version_id"], search_index["version_id"]}) > 1:
        errors.append("version_id mismatch across bundle files")

    floor_to_bld = {f["id"]: b["id"] for b in facility["buildings"] for f in b["floors"]}
    space_ids = {s["id"] for b in facility["buildings"] for f in b["floors"] for s in f["spaces"]}
    node_by_id = {n["id"]: n for n in nav_graph["nodes"]}
    vc_ids = {vc["id"] for vc in facility["vertical_connectors"]}

    for n in nav_graph["nodes"]:
        if n["floor_id"] not in floor_to_bld:
            errors.append(f"NavNode '{n['id']}' references unknown floor_id '{n['floor_id']}'")
        elif floor_to_bld[n["floor_id"]] != n["building_id"]:
            errors.append(f"NavNode '{n['id']}' building_id mismatch for floor '{n['floor_id']}'")

    for e in nav_graph["edges"]:
        fn = node_by_id.get(e["from_node_id"])
        tn = node_by_id.get(e["to_node_id"])
        if not fn:
            errors.append(f"NavEdge '{e['id']}' references unknown from_node_id '{e['from_node_id']}'")
        if not tn:
            errors.append(f"NavEdge '{e['id']}' references unknown to_node_id '{e['to_node_id']}'")
        if fn and tn and fn["floor_id"] != tn["floor_id"]:
            if e["mode"] == "walk":
                errors.append(f"NavEdge '{e['id']}' crosses floors using invalid mode 'walk'")
            if not e["vertical_connector_id"] or e["vertical_connector_id"] not in vc_ids:
                errors.append(f"NavEdge '{e['id']}' crosses floors without valid vertical_connector_id")
        if e["mode"] == "stairs" and e["accessibility"]["step_free"]:
            errors.append(f"NavEdge '{e['id']}' has mode 'stairs' but step_free=true")

    for vc in facility["vertical_connectors"]:
        for stop in vc["stops"]:
            if stop["floor_id"] not in floor_to_bld:
                errors.append(f"VerticalConnector '{vc['id']}' references unknown floor_id '{stop['floor_id']}'")
            if stop["space_id"] not in space_ids:
                errors.append(f"VerticalConnector '{vc['id']}' references unknown space_id '{stop['space_id']}'")
            if stop["nav_node_id"] not in node_by_id:
                errors.append(f"VerticalConnector '{vc['id']}' references unknown nav_node_id '{stop['nav_node_id']}'")

    for a in qr_anchors["anchors"]:
        if a["floor_id"] not in floor_to_bld:
            errors.append(f"QrAnchor '{a['id']}' references unknown floor_id '{a['floor_id']}'")
        node = node_by_id.get(a["nav_node_id"])
        if not node:
            errors.append(f"QrAnchor '{a['id']}' references unknown nav_node_id '{a['nav_node_id']}'")
        else:
            if node["building_id"] != a["building_id"] or node["floor_id"] != a["floor_id"]:
                errors.append(f"QrAnchor '{a['id']}' building/floor mismatch with NavNode '{node['id']}'")
            if (
                abs(a["position"]["x"] - node["x"]) > 1e-3
                or abs(a["position"]["y"] - node["y"]) > 1e-3
                or abs(a["position"]["z_m"] - node["z_m"]) > 1e-3
            ):
                errors.append(f"QrAnchor '{a['id']}' coordinates do not match NavNode '{node['id']}'")
        if facility["status"] == "published" and not a["verified"]:
            errors.append(f"QrAnchor '{a['id']}' is unverified in published bundle")

    for entry in search_index["entries"]:
        if entry["floor_id"] not in floor_to_bld:
            errors.append(f"SearchIndex '{entry['id']}' references unknown floor_id '{entry['floor_id']}'")
        if entry["nav_node_id"] not in node_by_id:
            errors.append(f"SearchIndex '{entry['id']}' references unknown nav_node_id '{entry['nav_node_id']}'")

    return errors


def main() -> int:
    registry, schemas = build_registry()
    valid_dir = ROOT / "fixtures" / "mock-hospital" / "valid"
    invalid_dir = ROOT / "fixtures" / "mock-hospital" / "invalid"

    manifest = load_json(valid_dir / "manifest.json")
    facility = load_json(valid_dir / "facility.json")
    nav_graph = load_json(valid_dir / "nav_graph.json")
    qr_anchors = load_json(valid_dir / "qr_anchors.json")
    search_index = load_json(valid_dir / "search_index.json")
    pos_valid = load_json(valid_dir / "position_estimate_sample.json")
    pos_lost = load_json(valid_dir / "position_estimate_lost.json")

    failed = False
    for label, schema_name, payload in [
        ("manifest.json", "bundle_manifest.schema.json", manifest),
        ("facility.json", "facility.schema.json", facility),
        ("nav_graph.json", "nav_graph.schema.json", nav_graph),
        ("qr_anchors.json", "qr_anchors.schema.json", qr_anchors),
        ("search_index.json", "search_index.schema.json", search_index),
        ("position_estimate_sample.json", "position_estimate.schema.json", pos_valid),
        ("position_estimate_lost.json", "position_estimate.schema.json", pos_lost),
    ]:
        validator = Draft202012Validator(
            schemas[schema_name],
            registry=registry,
            format_checker=Draft202012Validator.FORMAT_CHECKER,
        )
        errs = list(validator.iter_errors(payload))
        if errs:
            print(f"FAIL schema: {label} -> {errs[0].message}")
            failed = True
        else:
            print(f"PASS schema: {label}")

    hash_errors = validate_manifest_checksums(valid_dir, manifest)
    if hash_errors:
        print(f"FAIL manifest checksums: {hash_errors}")
        failed = True
    else:
        print("PASS manifest integrity: SHA-256 & byte sizes verified")

    ref_errors = validate_references(manifest, facility, nav_graph, qr_anchors, search_index)
    if ref_errors:
        print(f"FAIL references: {ref_errors}")
        failed = True
    else:
        print("PASS referential integrity & publish gate: valid mock-hospital bundle")

    broken_qr = load_json(invalid_dir / "broken_qr_node.json")
    broken_refs = validate_references(manifest, facility, nav_graph, broken_qr, search_index)
    if not broken_refs:
        print("FAIL negative test: broken_qr_node.json unexpectedly passed")
        failed = True
    else:
        print(f"PASS negative test: broken_qr_node.json rejected ({broken_refs[0]})")

    missing_floor = load_json(invalid_dir / "missing_floor_id.json")
    pos_validator = Draft202012Validator(
        schemas["position_estimate.schema.json"],
        registry=registry,
        format_checker=Draft202012Validator.FORMAT_CHECKER,
    )
    pos_errs = list(pos_validator.iter_errors(missing_floor))
    if not pos_errs:
        print("FAIL negative test: missing_floor_id.json unexpectedly passed")
        failed = True
    else:
        print(f"PASS negative test: missing_floor_id.json rejected ({pos_errs[0].message})")

    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
