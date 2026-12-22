"""Real deterministic floor-plan ingestion pipeline (Shapely + NetworkX + approved parsers)."""

from .orchestrator import PipelineOutput, process_floorplan_file

__all__ = ["PipelineOutput", "process_floorplan_file"]
