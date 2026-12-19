from django.db import migrations, models


def seed_invite_codes(apps, schema_editor):
    InviteCode = apps.get_model("menus", "InviteCode")
    for code in ("yiling", "meng"):
        InviteCode.objects.get_or_create(code=code)


def unseed_invite_codes(apps, schema_editor):
    InviteCode = apps.get_model("menus", "InviteCode")
    InviteCode.objects.filter(code__in=["yiling", "meng"]).delete()


class Migration(migrations.Migration):

    dependencies = [
        ("menus", "0001_initial"),
    ]

    operations = [
        migrations.CreateModel(
            name="InviteCode",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("code", models.CharField(max_length=64, unique=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
            ],
        ),
        migrations.RunPython(seed_invite_codes, unseed_invite_codes),
    ]
