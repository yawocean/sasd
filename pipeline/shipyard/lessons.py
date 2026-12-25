"""Incident log, deduplication and report-only rule proposals."""
from . import util, checks


def _path():
    return util.state_dir() / "lessons.json"


def log(requirement, reproduction, root_cause, retry_cost, prevention):
    book = util.load(_path()) if _path().exists() else {}
    key = util.digest_bytes(util.canon([requirement, root_cause]).encode())[7:19]
    item = book.setdefault(key, {"requirement": requirement, "root_cause": root_cause, "prevention": prevention,
                                 "count": 0, "retry_cost_s": 0, "reproductions": []})
    item["count"] += 1
    item["retry_cost_s"] += retry_cost
    if reproduction not in item["reproductions"]:
        item["reproductions"].append(reproduction)
    util.write_json(_path(), book)
    return key, item


def propose(rule, incident, bad, good, known_good, contract):
    """A rule is accepted as report-only only if it fails the bad case and passes the good ones."""
    fn = checks.RULES[rule]
    proof = {"fails_bad": bool(fn(bad, contract)), "passes_neighbour": not fn(good, contract),
             "passes_known_good": all(not fn(f, contract) for f in known_good)}
    if all(proof.values()):
        p = util.state_dir() / "proposed_rules.json"
        rules = util.load(p) if p.exists() else {}
        rules[rule] = {"version": 1, "source": f"incident {incident}"}
        util.write_json(p, rules)
        util.event("rule_proposed", rule=rule, incident=incident)
    return proof
