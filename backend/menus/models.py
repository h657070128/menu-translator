from django.db import models


class InviteCode(models.Model):
    code = models.CharField(max_length=64, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return self.code


class Recognition(models.Model):
    created_at = models.DateTimeField(auto_now_add=True)
    mode = models.CharField(max_length=16)
    model_name = models.CharField(max_length=32)
    preset = models.CharField(max_length=64)
    status = models.CharField(max_length=16)
    call_id = models.CharField(max_length=36)
    title = models.CharField(max_length=255, blank=True)
    item_count = models.PositiveIntegerField(default=0)
    fx = models.JSONField(null=True, blank=True)
    result = models.JSONField()
    basket = models.JSONField(default=list, blank=True)
    image = models.BinaryField(null=True, blank=True)
    image_type = models.CharField(max_length=64, default="image/jpeg")

    class Meta:
        ordering = ["-id"]

    def __str__(self):
        return self.title or f"识别 {self.pk}"
