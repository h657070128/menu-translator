from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("menus", "0003_invite_henry_kimi"),
    ]

    operations = [
        migrations.AddField(
            model_name="recognition",
            name="basket",
            field=models.JSONField(blank=True, default=list),
        ),
    ]
