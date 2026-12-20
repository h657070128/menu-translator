from django.db import migrations


def seed_invite_codes(apps, schema_editor):
    InviteCode = apps.get_model("menus", "InviteCode")
    for code in ("henry", "kimi"):
        InviteCode.objects.get_or_create(code=code)


def unseed_invite_codes(apps, schema_editor):
    InviteCode = apps.get_model("menus", "InviteCode")
    InviteCode.objects.filter(code__in=["henry", "kimi"]).delete()


class Migration(migrations.Migration):

    dependencies = [
        ("menus", "0002_invitecode"),
    ]

    operations = [
        migrations.RunPython(seed_invite_codes, unseed_invite_codes),
    ]
