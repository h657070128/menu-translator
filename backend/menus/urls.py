from django.urls import path

from . import views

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
]
