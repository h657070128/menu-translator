from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("menus", "0004_recognition_basket"),
    ]

    operations = [
        migrations.CreateModel(
            name="TourStory",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("note", models.TextField(blank=True)),
                ("title", models.CharField(blank=True, max_length=255)),
                ("story", models.TextField()),
                ("image", models.BinaryField(blank=True, null=True)),
                ("image_type", models.CharField(default="image/jpeg", max_length=64)),
            ],
            options={"ordering": ["-id"]},
        ),
        migrations.CreateModel(
            name="TranslateTurn",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("kind", models.CharField(max_length=16)),
                ("source_lang", models.CharField(max_length=8)),
                ("target_lang", models.CharField(max_length=8)),
                ("original", models.TextField()),
                ("translation", models.TextField()),
                ("image", models.BinaryField(blank=True, null=True)),
                ("image_type", models.CharField(default="image/jpeg", max_length=64)),
            ],
            options={"ordering": ["-id"]},
        ),
    ]
