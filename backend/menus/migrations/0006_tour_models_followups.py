from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("menus", "0005_tour_translate"),
    ]

    operations = [
        migrations.AddField(
            model_name="tourstory",
            name="vision_model",
            field=models.CharField(default="qwen3.8-flash", max_length=64),
        ),
        migrations.AddField(
            model_name="tourstory",
            name="followups",
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.AddField(
            model_name="translateturn",
            name="model_name",
            field=models.CharField(blank=True, max_length=64),
        ),
    ]
