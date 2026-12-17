// All three sources attach one local draft. Only the chat submit handler sends it.
function bindChatCapture({ button, files, attach, report }) {
  const dialog = document.getElementById('captureDialog');
  const video = dialog.querySelector('video');
  const shutter = dialog.querySelector('#takePicture');
  const hint = dialog.querySelector('p');
  const field = button.form.querySelector('textarea');
  let attempt = 0;
  function stop() {
    attempt++;
    video.srcObject?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    video.hidden = shutter.hidden = true;
    shutter.disabled = true;
  }
  function close() {
    stop();
    dialog.close();
  }
  function choose(file) {
    if (!file || !button.isConnected) return;
    close();
    attach(file);
    field.focus();
  }
  function paste(event) {
    const images = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith('image/'));
    if (!images.length) return;
    event.preventDefault();
    if (images.length > 1) {
      close();
      report('Paste one image at a time.');
    } else choose(images[0]);
  }
  field.onpaste = dialog.onpaste = paste;
  button.onclick = () => {
    hint.textContent = 'Attach one image up to 8 MB. Review it before sending.';
    dialog.showModal();
  };
  dialog.oncancel = stop;
  dialog.querySelector('#closeCapture').onclick = close;
  dialog.querySelector('#browsePhoto').onclick = () => {
    close();
    files.click();
  };
  files.onchange = () => {
    const file = files.files[0];
    files.value = '';
    choose(file);
  };
  dialog.querySelector('#pastePhoto').onclick = async () => {
    stop();
    const current = attempt;
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find(t => t.startsWith('image/'));
        if (!type) continue;
        const image = await item.getType(type);
        if (current === attempt && dialog.open) choose(image);
        return;
      }
    } catch {
      // Direct paste remains available when the browser restricts clipboard reads.
    }
    if (current === attempt) {
      close();
      field.focus();
      report('Copy an image, then paste in the message box with Ctrl+V, ⌘V or long-press → Paste.');
    }
  };
  dialog.querySelector('#openCamera').onclick = async () => {
    stop();
    const current = attempt;
    hint.textContent = 'Allow camera access to take a picture.';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } },
      });
      if (current !== attempt || !dialog.open || !button.isConnected) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      video.srcObject = stream;
      video.hidden = shutter.hidden = false;
      await video.play();
      if (current !== attempt) return;
      shutter.disabled = false;
      hint.textContent = 'Keep the whole page in view and the text in focus.';
      shutter.focus();
    } catch {
      if (current !== attempt) return;
      stop();
      hint.textContent = 'Camera unavailable. Allow camera access in your browser or browse for a photo.';
    }
  };
  shutter.onclick = () => {
    if (!video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    stop();
    const current = attempt;
    canvas.toBlob(blob => {
      if (current !== attempt || !dialog.open) return;
      if (blob) choose(blob);
      else hint.textContent = 'Could not capture the picture. Try again.';
    }, 'image/jpeg', 0.94);
  };
  dialog.stopCapture = close;
}
document.addEventListener('visibilitychange', () => {
  const dialog = document.getElementById('captureDialog');
  if (document.hidden && dialog?.open) dialog.stopCapture();
});
window.addEventListener('pagehide', () => document.getElementById('captureDialog')?.stopCapture?.());
