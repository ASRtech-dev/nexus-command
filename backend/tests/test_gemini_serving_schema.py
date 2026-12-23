"""Gemini gets a bound-free copy of response models; the app still validates strictly."""

from pydantic import BaseModel, Field

from app.infrastructure.llm.gemini_client import _serving_schema


class _Item(BaseModel):
    name: str = Field(..., min_length=3, max_length=10)
    score: int = Field(default=3, ge=1, le=5)


class _Outer(BaseModel):
    title: str | None = Field(default=None, max_length=20)
    items: list[_Item] = Field(default_factory=list, max_length=4)


def test_serving_schema_drops_bounds_but_keeps_shape() -> None:
    loose = _serving_schema(_Outer)
    text = str(loose.model_json_schema())
    for bound in ("maxLength", "minLength", "maximum", "minimum", "maxItems"):
        assert bound not in text
    assert set(loose.model_fields) == {"title", "items"}
    assert "name" in text and "score" in text
    # Cached: same class each time.
    assert _serving_schema(_Outer) is loose
    # The strict model still rejects what the loose one would let through.
    payload = '{"items": [{"name": "x", "score": 9}]}'
    loose.model_validate_json(payload)
    try:
        _Outer.model_validate_json(payload)
    except ValueError:
        pass
    else:  # pragma: no cover
        raise AssertionError("strict model must still enforce bounds")


def test_serving_schema_passes_non_models_through() -> None:
    raw = {"type": "object"}
    assert _serving_schema(raw) is raw
