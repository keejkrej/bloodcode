"""Makes an empty database with the official server's tables. usage: empty.py FROM.sqlite OUT.sqlite"""
import shutil, sqlite3, sys

shutil.copy(sys.argv[1], sys.argv[2])
db = sqlite3.connect(sys.argv[2])
tables = db.execute("SELECT name, sql LIKE 'CREATE VIRTUAL%' FROM sqlite_schema WHERE type = 'table'").fetchall()
indexes = [name for name, virtual in tables if virtual]
for name, virtual in tables:
    if "migration" in name or name.startswith("sqlite_") or any(name.startswith(i + "_") for i in indexes): continue
    if virtual: db.execute(f"INSERT INTO {name}({name}) VALUES ('delete-all')")
    else: db.execute(f'DELETE FROM "{name}"')
db.execute("DELETE FROM sqlite_sequence")
db.commit()
db.execute("VACUUM")
