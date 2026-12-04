const control = document.querySelector('[data-recording-control]')
const preview = document.querySelector('#reading-recording')

if (control && preview) {
  const still = preview.getAttribute('src')
  const recording = preview.dataset.recording
  let playing = false

  control.hidden = false
  control.addEventListener('click', () => {
    playing = !playing
    preview.src = playing ? recording : still
    control.textContent = playing ? '停止播放' : '播放拖动实录'
  })
}
