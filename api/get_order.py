from helpers.api import ApiHandler, Input, Output, Request
from usr.plugins.chat_archive.helpers.archive_data import get_order


class GetOrder(ApiHandler):
    """Return the saved custom chat order."""

    async def process(self, input: Input, request: Request) -> Output:
        order = get_order()
        return {
            "ok": True,
            "order": order,
        }
