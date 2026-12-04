"""
Judgment: structured decisions from decision models.

Send a state and typed questions, and get back probabilities, never generated
text. Question types:

- ``noul``: yes or no, answered as the probability of yes.
- ``choice``: one of several options, with a probability for each.
- ``score``: a point on a scale you describe.
"""

from typing import TYPE_CHECKING, Any, Dict, List, Optional, Union

if TYPE_CHECKING:
    from .client import Cencori

JudgmentState = Union[str, Dict[str, Any], List[Any]]


class JudgmentModule:
    """
    Example:
        >>> result = cencori.judgment.judge(
        ...     state="I was charged twice. Please refund the duplicate.",
        ...     questions={
        ...         "department": {
        ...             "type": "choice",
        ...             "instructions": "Which team should handle this?",
        ...             "criteria": {"billing": "Payments, invoicing, refunds", "technical": "Bugs, outages"},
        ...         },
        ...         "requests_refund": {"type": "noul", "instructions": "Does the customer request a refund?"},
        ...     },
        ... )
        >>> result["answers"]["department"]["choice"]
        'billing'
        >>> result["answers"]["requests_refund"]["noul"]
        0.97
    """

    def __init__(self, client: "Cencori") -> None:
        self._client = client

    def judge(self, state: JudgmentState, questions: Dict[str, Dict[str, Any]], *, model: Optional[str] = None) -> Dict[str, Any]:
        """
        Answer typed questions about a state.

        Args:
            state: What to judge: text, or any JSON value.
            questions: Name → question: ``{"type": "noul" | "choice" | "score", "instructions": ..., "criteria": ...}``.
                ``choice`` criteria map each option to its description; ``score`` criteria list the scale's levels.
            model: Any judgment model in the catalog. Default: the endpoint's default.

        Returns:
            {"object": "judgment", "model", "answers": {name: answer}, "usage"}
        """
        if state is None:
            raise ValueError("judgment.judge requires `state`")
        if not questions:
            raise ValueError("judgment.judge requires a non-empty `questions` dict")
        body: Dict[str, Any] = {"state": state, "questions": questions}
        if model:
            body["model"] = model
        return self._client._request("POST", "/api/v1/judgments", json=body)

    def list_models(self) -> Dict[str, Any]:
        """The judgment models, their pricing, and the question types they take."""
        return self._client._request("GET", "/api/v1/judgments")
