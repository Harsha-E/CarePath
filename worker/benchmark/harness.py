"""Reproducible benchmark harness for floor-plan parsers and ML adapters.

Records accuracy metrics, failure cases, inference time (ms), hardware info,
and commercial license status from worker/registry/model_registry.json.
"""

from __future__ import annotations

import json
import platform
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Callable, Optional

from worker.adapters.base import ExtractionResult, enforce_commercial_license


@dataclass
class BenchmarkRecord:
    registry_id: str
    input_file: str
    commercial_use_status: str
    code_license: str
    weights_license: str
    dataset_license: str
    inference_ms: float
    hardware: str
    wall_count: int
    space_count: int
    opening_count: int
    poi_count: int
    accuracy_metrics: dict[str, float] = field(default_factory=dict)
    failure_cases: list[str] = field(default_factory=list)


def detect_hardware() -> str:
    return f"{platform.system()} {platform.release()} | {platform.machine()} | CPU: {platform.processor() or 'unknown'}"


def run_benchmark(
    registry_id: str,
    input_file: Path,
    runner: Callable[[Path], ExtractionResult],
    *,
    accuracy_evaluator: Optional[Callable[[ExtractionResult], dict[str, float]]] = None,
    allow_non_commercial_research: bool = False,
) -> BenchmarkRecord:
    """Execute an adapter benchmark with license gating and wall-clock timing."""
    meta = enforce_commercial_license(
        registry_id,
        allow_non_commercial_research=allow_non_commercial_research,
    )

    t0 = time.perf_counter()
    result = runner(input_file)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    metrics = accuracy_evaluator(result) if accuracy_evaluator else {}

    return BenchmarkRecord(
        registry_id=meta.registry_id,
        input_file=str(input_file),
        commercial_use_status=meta.commercial_use_status,
        code_license=meta.code_license,
        weights_license=meta.weights_license,
        dataset_license=meta.dataset_license,
        inference_ms=elapsed_ms,
        hardware=detect_hardware(),
        wall_count=len(result.walls),
        space_count=len(result.spaces),
        opening_count=len(result.openings),
        poi_count=len(result.pois),
        accuracy_metrics=metrics,
        failure_cases=list(result.warnings),
    )


def write_benchmark_report(records: list[BenchmarkRecord], output_path: Path) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8") as fh:
        json.dump([asdict(r) for r in records], fh, indent=2)
