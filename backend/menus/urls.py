from django.urls import path

from . import guide_views, views

urlpatterns = [
    path("session", views.session),
    path("invite", views.invite),
    path("history", views.history_list),
    path("history/<int:record_id>", views.history_detail),
    path("history/<int:record_id>/basket", views.history_basket),
    path("history/<int:record_id>/image", views.history_image),
    path("history/<int:record_id>/thumb", views.history_thumb),
    path("history/<int:record_id>/crop/<str:dish_id>", views.history_crop),
    path("recognize", views.recognize),
    path("tour/place", guide_views.tour_place),
    path("tour", guide_views.tour_create),
    path("tour/history", guide_views.tour_list),
    path("tour/history/<int:record_id>", guide_views.tour_detail),
    path("tour/history/<int:record_id>/ask", guide_views.tour_ask),
    path("tour/history/<int:record_id>/image", guide_views.tour_image),
    path("tour/history/<int:record_id>/thumb", guide_views.tour_thumb),
    path("translate/text", guide_views.translate_text_view),
    path("translate/audio", guide_views.translate_audio_view),
    path("translate/image", guide_views.translate_image_view),
    path("translate/history", guide_views.translate_list),
    path("translate/history/<int:record_id>", guide_views.translate_detail),
    path("translate/history/<int:record_id>/image", guide_views.translate_image_file),
    path("translate/history/<int:record_id>/thumb", guide_views.translate_thumb),
    path("tts", guide_views.tts_view),
]
