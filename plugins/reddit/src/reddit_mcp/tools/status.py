"""archive_status (Session 1): how fresh the archive is, in plain words (L1, L2)."""

from __future__ import annotations

from typing import Any

from ..arctic import ARCHIVE_NOTICE, archive_tool, get_freshness, iso
from ..context import ServerContext


def register(mcp: Any, ctx: ServerContext) -> None:
    @archive_tool(mcp, title="Archive status")
    async def archive_status() -> dict:
        """Check whether the Reddit archive is up and how fresh its data is.

        Returns, in plain words: whether the archive API is available, how old the newest
        archived post and comment are (the ingest lag), how far the second pass that freezes
        scores has got, and any warning (a component down, or ingest that looks stopped).
        Call it when a search fails or comes back empty, or before you rely on recent data.
        """
        f = await get_freshness(ctx.client, max_age=30.0)
        summary, available = f.summary(), f.api_available
        if ctx.client.server_fault:
            at, cause = ctx.client.server_fault
            summary = (
                f"The archive API is not answering: the last request, at {iso(at)}, got {cause}. "
                f"What its status page says, which can be wrong about the API: {summary}"
            )
            available = False
        return {
            "source": ARCHIVE_NOTICE,
            "summary": summary,
            "available": available,
            "warnings": f.warnings,
            "checked_at": iso(f.checked_at),
            "components": f.components,
        }
