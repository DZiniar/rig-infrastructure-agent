"""UML-style diagram tools for the Rig agent.

The model sends a small graph of nodes and arrows instead of SVG or markup. The
service validates the spec, forwards it as a `diagram` event, and the desktop
draws it with its own components. Saved diagrams live in the project run log:
the Diagrams page lists them and `read_diagrams` gives the model the same specs
back on a later run.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Callable
from typing import Annotated, Any, Literal

from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

DIAGRAM_TOOL_NAME = "render_diagram"
READ_DIAGRAMS_TOOL_NAME = "read_diagrams"

MAX_NODES = 16
MAX_EDGES = 32
MAX_CLASS_LINES = 6
MAX_NODE_DETAILS = 8

NodeId = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=40,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$",
    ),
]
DiagramId = NodeId
NodeLabel = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
]
NodeDetail = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
]
ClassLine = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)
]
EdgeLabel = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
]
NodeDescription = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)
]
NodeFactLabel = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)
]
NodeFactValue = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]
NodeService = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
]
DiagramTitle = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]


class NodeFact(BaseModel):
    """One short label/value fact shown in a node's details panel."""

    label: NodeFactLabel = Field(
        description="Fact name, for example 'Port', 'Runtime' or 'Status'."
    )
    value: NodeFactValue = Field(
        description="Fact value as text, for example '8080', 'Go 1.24' or 'healthy'."
    )


class DiagramNode(BaseModel):
    """One box, participant or class in a diagram."""

    id: NodeId = Field(
        description="Unique short identifier used by the edges, for example 'api'."
    )
    label: NodeLabel = Field(description="Text shown in the box.")
    kind: Literal[
        "service", "database", "queue", "actor", "component", "note"
    ] = Field(
        default="service",
        description=(
            "Box style: actor for a person or client, service or component for "
            "software, database or queue for storage and messaging, note for a "
            "comment."
        ),
    )
    detail: NodeDetail | None = Field(
        default=None,
        description="Optional one-line subtitle, for example a namespace or protocol.",
    )
    description: NodeDescription | None = Field(
        default=None,
        description=(
            "What this service or component does, in one or two plain "
            "sentences. Shown when the user clicks the node."
        ),
    )
    details: list[NodeFact] | None = Field(
        default=None,
        max_length=MAX_NODE_DETAILS,
        description=(
            "Up to eight short facts shown when the user clicks the node, for "
            "example port, runtime, repository path, health endpoint, owner or "
            "status. Use only facts from tool output or the user."
        ),
    )
    service: NodeService | None = Field(
        default=None,
        description=(
            "Observability identity of this node: the exact Docker container, "
            "systemd unit, Loki or Prometheus service name returned by a tool. "
            "The user can open that service's logs from the node."
        ),
    )
    fields: list[ClassLine] | None = Field(
        default=None,
        max_length=MAX_CLASS_LINES,
        description="Class diagrams only: up to six attribute lines.",
    )
    methods: list[ClassLine] | None = Field(
        default=None,
        max_length=MAX_CLASS_LINES,
        description="Class diagrams only: up to six method lines.",
    )


class DiagramEdge(BaseModel):
    """One arrow between two nodes; for sequence diagrams, one message."""

    model_config = ConfigDict(populate_by_name=True)

    from_: NodeId = Field(
        alias="from",
        description="Node id where the arrow or message starts.",
    )
    to: NodeId = Field(description="Node id where the arrow or message ends.")
    label: EdgeLabel | None = Field(
        default=None,
        description="Optional arrow or message label, for example 'HTTPS' or 'SQL'.",
    )
    style: Literal["solid", "dashed"] = Field(
        default="solid",
        description="Solid for a call, dashed for a reply or asynchronous event.",
    )


class RenderDiagramInput(BaseModel):
    """Arguments of the diagram tool."""

    id: DiagramId = Field(
        default_factory=lambda: f"d-{uuid.uuid4().hex[:12]}",
        description=(
            "Diagram id. Omit to create a new diagram; to edit an existing "
            "one, pass the id returned by read_diagrams and the full new spec."
        ),
    )
    title: DiagramTitle = Field(description="Diagram title.")
    kind: Literal["flow", "class", "sequence"] = Field(
        default="flow",
        description=(
            "Flow for boxes and arrows, class for classes with fields and "
            "methods, sequence for participants and ordered messages."
        ),
    )
    nodes: list[DiagramNode] = Field(
        min_length=1,
        max_length=MAX_NODES,
        description="One to sixteen nodes with unique ids.",
    )
    edges: list[DiagramEdge] = Field(
        default_factory=list,
        max_length=MAX_EDGES,
        description=(
            "Zero to thirty-two arrows. Every 'from' and 'to' must name a node. "
            "For sequence diagrams the list order is the message order."
        ),
    )
    description: str | None = Field(
        default=None,
        max_length=500,
        description="Optional accessible description; the client generates one.",
    )

    @model_validator(mode="after")
    def check_references(self) -> "RenderDiagramInput":
        ids = [node.id for node in self.nodes]
        if len(set(ids)) != len(ids):
            raise ValueError("Every node id must be unique.")
        known = set(ids)
        for edge in self.edges:
            if edge.from_ not in known:
                raise ValueError(f'Edge starts at unknown node "{edge.from_}".')
            if edge.to not in known:
                raise ValueError(f'Edge ends at unknown node "{edge.to}".')
        return self


class ReadDiagramsInput(BaseModel):
    """Arguments of the diagram read tool."""

    title: str | None = Field(
        default=None,
        max_length=120,
        description="Optional case-insensitive part of a title to narrow the list.",
    )
    limit: int = Field(
        default=5,
        ge=1,
        le=12,
        description="How many saved diagrams to return, newest first.",
    )


def diagram_spec(payload: RenderDiagramInput) -> dict[str, Any]:
    """The wire shape shared with the desktop and the API."""
    nodes: list[dict[str, Any]] = []
    for node in payload.nodes:
        entry: dict[str, Any] = {
            "id": node.id,
            "label": node.label,
            "kind": node.kind,
        }
        if node.detail:
            entry["detail"] = node.detail
        if node.description:
            entry["description"] = node.description
        if node.details:
            entry["details"] = [
                {"label": detail.label, "value": detail.value}
                for detail in node.details
            ]
        if node.service:
            entry["service"] = node.service
        if node.fields:
            entry["fields"] = list(node.fields)
        if node.methods:
            entry["methods"] = list(node.methods)
        nodes.append(entry)

    edges: list[dict[str, Any]] = []
    for edge in payload.edges:
        entry = {"from": edge.from_, "to": edge.to}
        if edge.label:
            entry["label"] = edge.label
        if edge.style != "solid":
            entry["style"] = edge.style
        edges.append(entry)

    spec: dict[str, Any] = {
        "id": payload.id,
        "title": payload.title,
        "kind": payload.kind,
        "nodes": nodes,
        "edges": edges,
    }
    description = (payload.description or "").strip()
    if description:
        spec["description"] = description
    return spec


def diagram_summary(spec: dict[str, Any], updated: bool = False) -> str:
    """One line the model can read back after the call."""
    nodes = len(spec.get("nodes", []))
    edges = len(spec.get("edges", []))
    node_noun = "node" if nodes == 1 else "nodes"
    edge_noun = "arrow" if edges == 1 else "arrows"
    action = "Updated" if updated else "Rendered"
    note = (
        "The updated diagram replaces the saved version."
        if updated
        else ""
    )
    return (
        f'{action} the {spec.get("kind")} diagram "{spec.get("title")}" with '
        f"{nodes} {node_noun} and {edges} {edge_noun}, id {spec.get('id')}. "
        f"{note} It appears in the reply and on the project Diagrams page. "
        "Use read_diagrams to review saved diagrams or to get an id before "
        "editing one."
    )


class DiagramLibrary:
    """Diagrams saved for the project, newest first, plus this run's output."""

    def __init__(self, existing: list[dict[str, Any]] | None = None) -> None:
        self._diagrams = [diagram for diagram in (existing or []) if diagram]

    def add(self, spec: dict[str, Any]) -> bool:
        """Save one spec; returns True when it replaced an existing diagram."""
        for index, diagram in enumerate(self._diagrams):
            if diagram.get("id") == spec.get("id"):
                self._diagrams[index] = spec
                return True
        self._diagrams.insert(0, spec)
        return False

    def find(self, title: str | None, limit: int) -> list[dict[str, Any]]:
        needle = (title or "").strip().lower()
        matches = [
            diagram
            for diagram in self._diagrams
            if not needle
            or needle in str(diagram.get("title", "")).lower()
        ]
        return matches[:limit]

    def __len__(self) -> int:
        return len(self._diagrams)


def build_diagram_tools(
    emit: Callable[[dict[str, Any]], None] | None = None,
    existing: list[dict[str, Any]] | None = None,
) -> tuple[BaseTool, BaseTool]:
    """Bind the diagram writer and reader to one run.

    Both tools are pure Python: no filesystem, network or approval is involved.
    `existing` is the project's saved diagrams, newest first, loaded by the
    desktop before the run so the model can read earlier work.
    """
    library = DiagramLibrary(existing)

    async def render_diagram(
        title: str,
        nodes: list[DiagramNode],
        kind: Literal["flow", "class", "sequence"] = "flow",
        edges: list[DiagramEdge] | None = None,
        description: str | None = None,
        id: str | None = None,
    ) -> str:
        payload = RenderDiagramInput(
            id=id,
            title=title,
            kind=kind,
            nodes=nodes,
            edges=edges or [],
            description=description,
        )
        spec = diagram_spec(payload)
        updated = library.add(spec)
        if emit is not None:
            emit({"type": "diagram", "diagram": spec})
        return diagram_summary(spec, updated)

    async def read_diagrams(
        title: str | None = None,
        limit: int = 5,
    ) -> str:
        payload = ReadDiagramsInput(title=title, limit=limit)
        found = library.find(payload.title, payload.limit)
        if not found:
            return json.dumps(
                {
                    "count": 0,
                    "saved": len(library),
                    "diagrams": [],
                    "note": "No saved diagrams match this project yet.",
                },
                ensure_ascii=False,
            )
        return json.dumps(
            {"count": len(found), "saved": len(library), "diagrams": found},
            ensure_ascii=False,
        )

    render_tool = StructuredTool.from_function(
        coroutine=render_diagram,
        name=DIAGRAM_TOOL_NAME,
        description=(
            "Draw or edit a UML-style diagram in the reply and save it to the "
            "project Diagrams page. Use it to explain architecture or a "
            "sequence: call flows, service dependencies, class structure or "
            "messages between participants. Supply nodes and arrows as data "
            "with unique node ids; never send SVG or markup. Keep one idea per "
            "diagram: four to eight nodes, short labels, technology in detail, "
            "arrow labels of a few words. List nodes in flow order; the layout "
            "follows the arrows, so avoid cycles and backward arrows. "
            "kind='flow' draws boxes and arrows, kind='class' adds up to four "
            "fields and four methods per box, and kind='sequence' draws "
            "participants and ordered messages (dashed for replies). Nodes are "
            "interactive: clicking one opens its details panel, so fill each "
            "node's description with one or two sentences about what the "
            "service does, and details with up to eight short label/value "
            "facts such as runtime, port, repository path, health endpoint, "
            "owner or status. When a tool reported the container, unit or log "
            "service name for a node, set its service field to that exact name "
            "so the user can open the service's logs from the diagram. Use only "
            "facts from tool output or the user; omit what you do not know "
            "instead of inventing it. To edit an "
            "existing diagram, call read_diagrams first, then pass its id and "
            "the full replacement spec, including the descriptions you want to "
            "keep; the saved diagram is updated in place "
            "instead of duplicated. Omit id for a new diagram. At most 16 nodes "
            "and 32 arrows, but prefer far fewer. Example: title='Checkout "
            "flow', kind='flow', nodes=[{id:'web',label:'Web app',"
            "kind:'actor'},{id:'api',label:'Checkout API',kind:'service',"
            "detail:'payments-svc',service:'checkout-api',"
            "description:'Validates carts and creates orders.',details:[{label:"
            "'Runtime',value:'Node 22'},{label:'Port',value:'8080'}]},"
            "{id:'db',label:'Orders DB',"
            "kind:'database',detail:'Postgres'}], edges=[{from:'web',to:'api',"
            "label:'POST /checkout'},{from:'api',to:'db',label:'insert'}]."
        ),
        args_schema=RenderDiagramInput,
    )
    read_tool = StructuredTool.from_function(
        coroutine=read_diagrams,
        name=READ_DIAGRAMS_TOOL_NAME,
        description=(
            "Read the diagrams already saved for this project as JSON, newest "
            "first. Use it before drawing another diagram, to extend or redraw "
            "an existing one, or when the user refers to a diagram from an "
            "earlier run. Optionally filter by part of the title."
        ),
        args_schema=ReadDiagramsInput,
    )
    return render_tool, read_tool
