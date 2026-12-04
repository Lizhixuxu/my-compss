from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from compass_agent.main import app
from compass_agent.settings import Settings
from fastapi.testclient import TestClient


def test_rejects_external_scope_without_echo():
    with TestClient(app) as client:
        response = client.post(
            "/v1/invocations",
            json={
                "modelId": "m",
                "title": "protected",
                "input": "private content",
                "tenantId": str(uuid4()),
            },
        )
        assert response.status_code == 422
        assert "private content" not in response.text
        assert "no-store" in response.headers["cache-control"]


def test_application_credential_cannot_read_usage():
    settings = Settings(compass_web_to_agent_token="w" * 32, compass_agent_to_web_token="a" * 32)
    with (
        patch("compass_agent.invocations.get_settings", return_value=settings),
        TestClient(app) as c,
    ):
        response = c.post(
            "/internal/v1/usage",
            headers={"Authorization": "Bearer " + "c" * 32},
            json={
                "target": {
                    "action": "usage.export",
                    "tenantId": str(uuid4()),
                    "applicationId": str(uuid4()),
                },
                "proof": "not-a-delegation",
            },
        )
        assert response.status_code == 403


@pytest.mark.parametrize("model,expected", [("unconfigured", 503), ("other", 503)])
def test_missing_endpoint_or_changed_model_cannot_succeed(model, expected):
    grant = {"tenantId": str(uuid4()), "applicationId": str(uuid4()), "modelId": model}
    with (
        patch("compass_agent.invocations.authorize", AsyncMock(return_value=grant)),
        TestClient(app) as c,
    ):
        r = c.post(
            "/v1/invocations",
            headers={"Authorization": "Bearer app-secret"},
            json={"modelId": "unconfigured", "input": "sample", "title": "sample"},
        )
        assert r.status_code == expected
