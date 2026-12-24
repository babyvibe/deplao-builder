# Packs the app for $CHIP with $COMMAND, in up to 3 tries (action.yml says why).
for attempt in 1 2 3; do
  if eval "$COMMAND"; then
    # Packing the other chip writes a latest-mac.yml of its own
    mv "$OUTPUT/latest-mac.yml" "$OUTPUT/latest-mac-$CHIP.yml"
    exit
  fi
  echo "::warning::Đóng gói bản $CHIP lỗi lần $attempt/3 (thường do hdiutil chập chờn trên runner), thử lại..."
  for volume in /Volumes/Deplao*; do [ -d "$volume" ] && hdiutil detach "$volume" -force || true; done
  sudo pkill -9 XProtect >/dev/null 2>&1 || true
  sleep 20
done
exit 1
