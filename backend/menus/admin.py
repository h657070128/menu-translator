from django.contrib import admin

from .models import InviteCode, Recognition


@admin.register(InviteCode)
class InviteCodeAdmin(admin.ModelAdmin):
    list_display = ("id", "code", "created_at")
    search_fields = ("code",)


@admin.register(Recognition)
class RecognitionAdmin(admin.ModelAdmin):
    list_display = ("id", "created_at", "title", "item_count", "status", "mode", "model_name")
    list_filter = ("status", "mode", "model_name")
    search_fields = ("title", "call_id")
    readonly_fields = ("created_at", "call_id", "fx", "result", "basket")
