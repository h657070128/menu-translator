import logging
import time

logger = logging.getLogger("menus.api")


class ApiLogMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        started = time.time()
        response = self.get_response(request)
        if request.path.startswith("/api/"):
            logger.info(
                "%s %s -> %s %.0fms",
                request.method,
                request.path,
                getattr(response, "status_code", "?"),
                (time.time() - started) * 1000,
            )
        return response
