from helpers.api import ApiHandler, Input, Output, Request, Response
from usr.plugins.chat_archive.helpers.archive_data import save_order


class SaveOrder(ApiHandler):
    """Persist a custom chat ordering."""

    async def process(self, input: Input, request: Request) -> Output:
        order = input.get("order", [])
        if not isinstance(order, list):
            return Response("order must be a list of chat IDs", 400)

        save_order(order)

        return {"ok": True}
