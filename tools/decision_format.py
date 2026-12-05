"""Decision file format written by the dashboard.

Each file is decisions/<id>.json and contains:
  id, decision (approve|reject|change|done), note, decided_at (UTC ISO-8601)
  and optionally edited_text (the full draft text Ian edited, for change).
"""

import re

DECISIONS = ("approve", "reject", "change", "done")
REQUIRED_FIELDS = ("id", "decision", "note", "decided_at")
OPTIONAL_FIELDS = ("edited_text",)
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$")
ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$")


class DecisionFormatError(ValueError):
    """The decision record does not match the file format."""


def build_decision_record(item_id, decision, note, decided_at, edited_text=None, include_edited_text=None):
    """Return the object stored in decisions/<id>.json.

    Pass include_edited_text=True (or a string edited_text) to add the optional
    edited_text field. Existing records without that field still parse.
    """
    if not isinstance(item_id, str) or ID_RE.fullmatch(item_id) is None:
        raise DecisionFormatError("id must be a safe file name token.")
    if decision not in DECISIONS:
        raise DecisionFormatError("decision must be approve, reject, change, or done.")
    if not isinstance(note, str):
        raise DecisionFormatError("note must be a string.")
    if not isinstance(decided_at, str) or ISO_RE.fullmatch(decided_at) is None:
        raise DecisionFormatError("decided_at must be a UTC ISO-8601 timestamp.")
    if include_edited_text is None:
        include_edited_text = edited_text is not None
    if include_edited_text and not isinstance(edited_text, str):
        raise DecisionFormatError("edited_text must be a string.")
    record = {
        "id": item_id,
        "decision": decision,
        "note": note,
        "decided_at": decided_at,
    }
    if include_edited_text:
        record["edited_text"] = edited_text
    return record


def parse_decision_record(data):
    """Validate a decoded decision file and return a normalised record."""
    if not isinstance(data, dict):
        raise DecisionFormatError("decision file must be a JSON object.")
    allowed = set(REQUIRED_FIELDS) | set(OPTIONAL_FIELDS)
    extra = set(data) - allowed
    if extra:
        raise DecisionFormatError("decision file has unexpected fields.")
    missing = [field for field in REQUIRED_FIELDS if field not in data]
    if missing:
        raise DecisionFormatError("decision file is missing required fields.")
    has_edited = "edited_text" in data
    return build_decision_record(
        data["id"],
        data["decision"],
        data["note"],
        data["decided_at"],
        edited_text=data.get("edited_text") if has_edited else None,
        include_edited_text=has_edited,
    )


def decision_relpath(item_id):
    """Relative path inside the ticks repo for an item id."""
    record_id = build_decision_record(item_id, "approve", "", "2020-01-01T00:00:00Z")["id"]
    return f"decisions/{record_id}.json"
