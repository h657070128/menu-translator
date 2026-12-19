from .models import InviteCode

COOKIE = "menu_invite"


def code_matches(candidate):
    code = (candidate or "").strip()
    if not code:
        return False
    return InviteCode.objects.filter(code=code).exists()


def request_code(request):
    return (
        request.headers.get("X-Invite-Code")
        or request.query_params.get("invite")
        or request.COOKIES.get(COOKIE)
        or ""
    ).strip()


def request_invited(request):
    return code_matches(request_code(request))
