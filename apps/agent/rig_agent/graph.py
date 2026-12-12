"""LangGraph graph for the Rig agent.

The model answers with the Rig system prompt and the thread so far. The graph
has a tool node whenever the run provides tools (currently the read-only
workspace tools); the service surface stays the same as tools are added.
"""

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import SystemMessage
from langchain_core.tools import BaseTool
from langchain_openai import ChatOpenAI
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import MessagesState
from langgraph.prebuilt import ToolNode, tools_condition

from .agents import RIG_SYSTEM_PROMPT
from .config import Settings


def build_model(
    settings: Settings, session_id: str, model: str | None = None
) -> BaseChatModel:
    """A model bound to one run.

    OpenCode Go routes and caches per session, so every run sends a stable
    `x-opencode-session` header. `model` overrides the deployment default when
    the chat picked one of the allowed alternatives.
    """
    headers = {
        "User-Agent": "rig-agent/0.1",
        "x-opencode-session": session_id,
    }
    if settings.org_id:
        headers["x-opencode-org-id"] = settings.org_id

    return ChatOpenAI(
        model=model or settings.model,
        api_key=settings.api_key,
        base_url=settings.base_url,
        timeout=settings.request_timeout,
        default_headers=headers,
        # A custom base URL turns LangChain's automatic usage streaming off, so
        # ask for it explicitly: the final chunk then carries the provider's
        # real input/output token counts.
        stream_usage=True,
    )


def build_graph(
    model: BaseChatModel,
    tools: list[BaseTool] | None = None,
    system_prompt: str = RIG_SYSTEM_PROMPT,
):
    """Compile the graph for one run.

    Building per request is cheap and keeps the model bound to the run's
    session header. `tools` is exactly what the agent may call.
    """
    tools = tools or []
    bound = model.bind_tools(tools) if tools else model

    async def answer(state: MessagesState) -> dict:
        response = await bound.ainvoke(
            [SystemMessage(content=system_prompt), *state["messages"]]
        )
        return {"messages": [response]}

    graph = StateGraph(MessagesState)
    graph.add_node("answer", answer)
    graph.add_edge(START, "answer")

    if tools:
        graph.add_node("tools", ToolNode(tools, handle_tool_errors=True))
        graph.add_conditional_edges(
            "answer", tools_condition, {"tools": "tools", END: END}
        )
        graph.add_edge("tools", "answer")
    else:
        graph.add_edge("answer", END)

    return graph.compile()
