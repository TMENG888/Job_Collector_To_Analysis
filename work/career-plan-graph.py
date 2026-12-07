"""A bounded dependency graph; RPC handlers retain ownership of data and effects."""
import json
import sys
import threading
from typing import TypedDict, Annotated
from langgraph.graph import StateGraph, START, END

def merge(a, b):
    return {**a, **b}

class State(TypedDict, total=False):
    plan: dict
    results: Annotated[dict, merge]

lock = threading.Lock()
def rpc(name, payload):
    with lock:
        print(json.dumps({"call": name, "payload": payload}, ensure_ascii=False), flush=True)
        reply = json.loads(sys.stdin.readline())
    if "error" in reply:
        raise RuntimeError(reply["error"])
    return reply["value"]

def build(plan):
    graph = StateGraph(State)
    for task in plan["tasks"]:
        def run(state, task=task):
            deps = {key: state["results"][key] for key in task["depends_on"]}
            return {"results": {task["id"]: rpc(task["operation"], {"task": task, "dependencies": deps})}}
        graph.add_node(task["id"], run)
    for task in plan["tasks"]:
        graph.add_edge(task["depends_on"] or START, task["id"])
    graph.add_edge("answer", END)
    return graph.compile()

if __name__ == "__main__":
    try:
        payload = json.loads(sys.stdin.readline())
        state = build(payload["plan"]).invoke({"plan": payload["plan"], "results": {}}, {"recursion_limit": 30})
        print(json.dumps({"done": state["results"]["answer"]}, ensure_ascii=False), flush=True)
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False), flush=True)
        sys.exit(1)
