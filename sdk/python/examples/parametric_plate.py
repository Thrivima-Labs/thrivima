"""Create a document, build a variable-driven plate, version it and export STEP.

    python examples/parametric_plate.py http://localhost:8080 you@example.com password
"""
import sys

from graphicad import Client

base, email, password = sys.argv[1:4]
gc = Client(base)
gc.login(email, password)
org = gc.me()["orgs"][0]["id"]
project = gc.create_project(org, "SDK examples")
doc = gc.create_document(project["id"], "Parametric plate")
ps = gc.part_studio(doc["id"])
ps.set_variable("width", "60 mm")
sk = ps.add_rectangle_sketch(60, 30, width_expr="width")
ps.add_extrude(sk, "5 mm")
result = ps.regenerate()
print("volume:", result["bodies"][0]["mass"]["volume"], "mm³")
gc.create_version(doc["id"], "V1", "Created from the Python SDK")
for w in (40, 80):
    ps.set_variable("width", f"{w} mm")
    print(w, "mm →", ps.regenerate()["bodies"][0]["mass"]["volume"], "mm³")
gc.export(doc["id"], "main", ps.tab_id, "step", "plate.step")
print("wrote plate.step")
