from django.urls import path

from . import views

urlpatterns = [
    path("history", views.history_list),
    path("history/<int:record_id>", views.history_detail),
    path("history/<int:record_id>/image", views.history_image),
    path("history/<int:record_id>/thumb", views.history_thumb),
    path("recognize", views.recognize),
]
