"""
NEURAL Text_to_Speech Engine (Edge TTS + Fallback).

Primary Engine: Microsoft Edge Neural TTS (Cloud, High Quality)
Secondary Engine: Piper Neural TTS (Local, Medium Quality)
Fallback Engine: pyttsx3 (System, Robotic)

Features:
- Natural, human-like voice (Emma/Jenny)
- Prosody & Emotion modulation
- Async generation (wrapped for sync usage)
- Resilient fallback chain
"""

import logging
import os
import subprocess
import time
import tempfile
import threading
import asyncio
from typing import Optional

# Audio Libraries
try:
    import sounddevice as sd
    import soundfile as sf
except ImportError:
    sd = None
    sf = None

try:
    from playsound import playsound
    PLAYSOUND_AVAILABLE = True
except ImportError:
    PLAYSOUND_AVAILABLE = False

# Local Modules
try:
    from agent.voice.emotion_controller import (
        EmotionController, Emotion, EmotionSettings, EMOTION_PROFILES
    )
except ImportError:
    EmotionController = None
    EMOTION_PROFILES = {}

try:
    import edge_tts
    EDGE_TTS_AVAILABLE = True
except ImportError:
    EDGE_TTS_AVAILABLE = False

try:
    from agent.voice.prosody_processor import ProsodyProcessor
except ImportError:
    ProsodyProcessor = None


# Chatterbox disabled for RAM/startup efficiency (Piper is primary local neural voice)
CHATTERBOX_AVAILABLE = False
ChatterboxTTS = None


class TextToSpeech:
    """
    Production-Ready Neural TTS Engine.
    
    Priority:
    1. Edge Neural TTS (Online, Human-like)
    2. Chatterbox TTS (Local, High Quality)
    3. Piper TTS (Local, Medium Quality)
    4. pyttsx3 (Offline, Robotic)
    """
    
    # Edge TTS Configuration
    EDGE_VOICE = "en-GB-RyanNeural" # Consistent British male voice & multilingual neural fallback
    DEFAULT_LENGTH_SCALE = 0.85     # Crisp, fluid conversational cadence (no slow word-by-word gaps)
    
    def __init__(self, piper_path="piper/piper.exe", model_path="piper/en_GB-alan-medium.onnx", length_scale: float = None):
        from agent.core.data_paths import resolve_model_path
        self.logger = logging.getLogger("TTS")
        self.piper_path = piper_path if os.path.exists(piper_path) else str(resolve_model_path(piper_path))
        self.model_path = model_path if os.path.exists(model_path) else str(resolve_model_path(model_path))
        self.length_scale = self.DEFAULT_LENGTH_SCALE if length_scale is None else float(length_scale)
        self._stop_event = threading.Event()
        self._active_process = None
        
        # State
        self.use_fallback_only = False
        
        # Check components
        self._check_piper()
        
        # Prosody
        self.prosody = ProsodyProcessor() if ProsodyProcessor else None
        

        # Init emergency fallback
        self._init_fallback()
        
        # Chatterbox (Local Neurual)
        self.chatterbox = None
        if CHATTERBOX_AVAILABLE:
            try:
                # Initialize with default settings (CPU/CUDA auto-detect)
                # Note: First run will download models (~1GB)
                import torch
                device = "cuda" if torch.cuda.is_available() else "cpu"
                self.logger.info(f"Loading Chatterbox TTS on {device}...")
                # self.chatterbox = ChatterboxTTS.from_pretrained(device)
                # self.logger.info("Chatterbox TTS Loaded.")
                self.logger.warning("Chatterbox TTS disabled (stability)")
            except Exception as e:
                self.logger.error(f"Failed to load Chatterbox: {e}")
        
        if not EDGE_TTS_AVAILABLE:
            self.logger.warning("Edge TTS library not installed (pip install edge-tts).")
        
        primary_desc = f"Piper ({self.model_path})" if self.has_piper else f"EdgeTTS ({self.EDGE_VOICE})"
        self.logger.info(f"TTS Engine Initialized. Primary: {primary_desc}")
        if PLAYSOUND_AVAILABLE:
            self.logger.info("Audio Playback: playsound (Native)")
        else:
             self.logger.info("Audio Playback: PowerShell (Fallback)")

    def _check_piper(self):
        """Check availability of Piper (Secondary)."""
        self.has_piper = False
        if os.path.exists(self.piper_path):
             # Check model
            if os.path.exists(self.model_path):
                self.has_piper = True
            else:
                # Try glob inside backend/models/piper and legacy piper/
                import glob
                from agent.core.data_paths import get_models_root
                onnx = glob.glob(str(get_models_root() / "piper" / "*.onnx")) or glob.glob("piper/*.onnx")
                if onnx:
                    self.model_path = onnx[0]
                    self.has_piper = True
        
        if self.has_piper:
            self.logger.info(f"secondary: Piper enabled ({self.model_path})")
        else:
            self.logger.warning("secondary: Piper NOT available.")

    def _init_fallback(self):
        """Initialize pyttsx3 (Tertiary)."""
        try:
            import pyttsx3
            # Test init
            e = pyttsx3.init()
            del e
        except Exception as e:
            self.logger.error(f"pyttsx3 init failed: {e}")

    def stop(self):
        """Stop active speech playback immediately."""
        self._stop_event.set()
        proc = getattr(self, "_active_process", None)
        if proc is not None:
            try:
                proc.terminate()
                if proc.poll() is None:
                    proc.kill()
            except Exception:
                pass
            self._active_process = None

    def speak(
        self,
        text: str,
        emotion: str = "neutral",
        wait: bool = True,
        on_level_callback=None,
        preferred_lang: str = None,
    ):
        """
        Speak text with best available engine in matched language.
        
        Args:
           text: Raw text.
           emotion: Emotional context key.
           wait: Block until finished (highly recommended).
           on_level_callback: Optional callback(rms: float, spectrum: list[int]) during playback.
           preferred_lang: Optional BCP-47/ISO language hint.
        """
        if not text:
            return

        self._stop_event.clear()
        self.logger.info(f"🗣 Speaking ({emotion}): {text[:60]}")

        # Clean markdown/symbols while preserving non-ASCII scripts AND combining marks (Hindi/Marathi/etc.)
        import re
        clean_text = text.replace("—", ", ").replace(" – ", ", ").replace("; ", ". ").replace(": ", ", ")
        clean_text = re.sub(r'[\*_#~`\[\]{}|<>^=]', '', clean_text)
        clean_text = re.sub(r'\s+', ' ', clean_text).strip()
        clean_text = re.sub(r'\s+([.,!?])', r'\1', clean_text)

        if not clean_text:
            return

        # Detect language for multilingual neural voice selection
        try:
            from agent.core.language_utils import detect_language_hint, edge_voice_for_lang
            lang_tag, lang_iso, _ = detect_language_hint(clean_text, preferred_lang=preferred_lang)
            target_edge_voice = edge_voice_for_lang(lang_tag)
        except Exception:
            lang_iso = "en"
            target_edge_voice = self.EDGE_VOICE

        # 1. Get Emotion Settings
        settings = None
        if EMOTION_PROFILES and Emotion:
            try:
                em_enum = Emotion(emotion.lower())
                settings = EMOTION_PROFILES.get(em_enum)
            except Exception:
                pass
        
        # 2. Prosody Processing (English Piper/Edge only so non-Latin script isn't broken)
        processed_text = clean_text
        if self.prosody and lang_iso == "en":
            processed_text = self.prosody.process(clean_text, settings)
        
        # Non-English replies require multilingual neural Edge TTS (English Piper cannot read Devanagari etc.)
        if lang_iso != "en" and EDGE_TTS_AVAILABLE and not self.use_fallback_only:
            try:
                if self._speak_edge(processed_text, settings, voice_name=target_edge_voice):
                    return
            except Exception as e:
                self.logger.error(f"Multilingual Edge TTS ({target_edge_voice}) failed: {e}")

        # Priority 1 (English): Piper (Local Neural - instant offline male voice)
        if self.has_piper and not self._stop_event.is_set():
            try:
                self._speak_piper(processed_text, settings, on_level_callback=on_level_callback)
                return
            except Exception as e:
                self.logger.error(f"Piper failed: {e}")

        # Priority 2: Chatterbox (Local Neural)
        if self.chatterbox and not self.use_fallback_only and not self._stop_event.is_set():
            try:
                self._speak_chatterbox(processed_text, settings)
                return
            except Exception as e:
                self.logger.error(f"Chatterbox attempt failed: {e}")

        # Priority 3: Edge TTS (Online neural voice fallback)
        if EDGE_TTS_AVAILABLE and not self.use_fallback_only and not self._stop_event.is_set():
            try:
                success = self._speak_edge(processed_text, settings, voice_name=target_edge_voice)
                if success:
                    return
            except Exception as e:
                self.logger.error(f"Edge TTS failed: {e}")
        
        # Priority 4: System (Robotic)
        if not self._stop_event.is_set():
            self._speak_system(clean_text, settings)

    def _speak_edge(self, text: str, settings, voice_name: str = None) -> bool:
        """
        Execute Edge TTS generation and interruptible playback.
        Returns True if successful.
        """
        try:
            voice_id = voice_name or self.EDGE_VOICE
            # Brisk, fluid cadence (+18% default) so speech never sounds slow or choppy
            base_speed_pct = int(round((1.0 / self.length_scale - 1.0) * 100)) if self.length_scale > 0 else 18
            speed_mod = settings.speed_modifier if settings else 1.0
            speed_pct = base_speed_pct + int((speed_mod - 1.0) * 100)
            rate = f"+{speed_pct}%" if speed_pct >= 0 else f"{speed_pct}%"
            volume = "+0%"
            pitch = "+0Hz"
            
            if settings:
                vol_pct = int((settings.volume_modifier - 1.0) * 100)
                volume = f"+{vol_pct}%" if vol_pct >= 0 else f"{vol_pct}%"
            
            fp = tempfile.NamedTemporaryFile(suffix=".mp3", delete=False)
            fp.close()
            output_file = fp.name
            
            def _run_async():
                async def _gen():
                    communicate = edge_tts.Communicate(text, voice_id, rate=rate, volume=volume, pitch=pitch)
                    await communicate.save(output_file)
                asyncio.run(_gen())

            t = threading.Thread(target=_run_async)
            t.start()
            while t.is_alive():
                if self._stop_event.is_set():
                    break
                t.join(timeout=0.05)

            if self._stop_event.is_set():
                try:
                    os.remove(output_file)
                except Exception:
                    pass
                return True
            
            if not os.path.exists(output_file) or os.path.getsize(output_file) == 0:
                self.logger.error("Edge TTS produced empty file")
                return False
            
            self.logger.info(f"Audio generated ({voice_id}, {os.path.getsize(output_file)} bytes). Playing...")
            self._play_mp3_windows(output_file)
            
            try:
                os.remove(output_file)
            except Exception:
                pass
                
            return True

        except Exception as e:
            self.logger.warning(f"Edge TTS attempt error: {e}")
            return False

    def _play_mp3_windows(self, file_path):
        """Play MP3/WAV using Windows Media Player COM object (interruptible via stop())."""
        safe_path = str(file_path).replace("'", "''")
        ps_script = f"""
        $w = New-Object -ComObject WMPlayer.OCX
        $w.settings.autoStart = $True
        $w.settings.volume = 100
        $w.URL = '{safe_path}'
        $start = Get-Date
        $started = $False
        while ($True) {{
            Start-Sleep -Milliseconds 60
            $st = [int]$w.playState
            if ($st -eq 3) {{ $started = $True }}
            if ($started -and $st -eq 1) {{ break }}
            if (((Get-Date) - $start).TotalSeconds -gt 45) {{ break }}
            if (-not $started -and ((Get-Date) - $start).TotalSeconds -gt 2 -and $st -eq 1) {{ break }}
        }}
        $w.controls.stop()
        $w.close()
        """
        cmd = ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_script]
        startupinfo = subprocess.STARTUPINFO()
        startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        proc = None
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                startupinfo=startupinfo,
            )
            self._active_process = proc
            start_ts = time.perf_counter()
            while proc.poll() is None:
                if self._stop_event.is_set() or (time.perf_counter() - start_ts) > 50.0:
                    try:
                        proc.terminate()
                    except Exception:
                        pass
                    break
                time.sleep(0.05)
        except Exception as e:
            self.logger.error(f"PowerShell playback error: {e}")
        finally:
            if self._active_process is proc:
                self._active_process = None

    def synthesise_wav_bytes(self, text: str, length_scale: float = None) -> bytes:
        """Synthesise text to WAV bytes using local Piper male voice."""
        if not self.has_piper or not text or not text.strip():
            return b""
        effective_scale = self.length_scale if length_scale is None else float(length_scale)
        fp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        temp_wav = fp.name
        fp.close()
        try:
            cmd = [
                self.piper_path,
                "--model", self.model_path,
                "--output_file", temp_wav,
                "--length_scale", f"{effective_scale:.2f}",
                "--noise_scale", "0.70",
                "--noise_w", "0.86",
                "--sentence_silence", "0.14",
            ]
            startupinfo = subprocess.STARTUPINFO()
            startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            process = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                startupinfo=startupinfo,
                encoding='utf-8',
            )
            process.communicate(input=text)
            if process.returncode == 0 and os.path.exists(temp_wav):
                with open(temp_wav, "rb") as f:
                    return f.read()
            return b""
        finally:
            try:
                if os.path.exists(temp_wav):
                    os.remove(temp_wav)
            except Exception:
                pass

    def _speak_piper(self, text: str, settings, on_level_callback=None):
        """Execute Piper TTS and stream live amplitude + 42-band spectrum while playing."""
        if not self.has_piper:
            raise Exception("Piper not configured")

        length_scale = self.length_scale
        noise_scale = 0.68
        noise_w = 0.84
        sentence_silence = 0.14
        if settings and settings.speed_modifier:
            length_scale = max(0.78, min(1.00, self.length_scale / settings.speed_modifier))
            if settings.speed_modifier > 1.0:
                noise_scale = 0.74
                noise_w = 0.90
            elif settings.speed_modifier < 0.95:
                noise_scale = 0.62
                noise_w = 0.80
                sentence_silence = 0.20

        fp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        temp_wav = fp.name
        fp.close()

        cmd = [
            self.piper_path,
            "--model", self.model_path,
            "--output_file", temp_wav,
            "--length_scale", f"{length_scale:.2f}",
            "--noise_scale", f"{noise_scale:.2f}",
            "--noise_w", f"{noise_w:.2f}",
            "--sentence_silence", f"{sentence_silence:.2f}",
        ]

        startupinfo = subprocess.STARTUPINFO()
        startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW

        process = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, startupinfo=startupinfo, encoding='utf-8')
        process.communicate(input=text)

        if process.returncode == 0 and os.path.exists(temp_wav):
            try:
                if sd and sf:
                    import numpy as np
                    from agent.voice.sound_cue import play_pcm_blocking

                    data, fs = sf.read(temp_wav, dtype='float32')

                    def _emit_chunk_levels(chunk: np.ndarray):
                        if not on_level_callback or len(chunk) == 0:
                            return
                        rms = float(np.sqrt(np.mean(np.square(chunk))))
                        rms_norm = min(1.0, rms * 3.5)
                        padded = chunk if len(chunk) >= 256 else np.pad(chunk, (0, 256 - len(chunk)))
                        mag = np.abs(np.fft.rfft(padded * np.hanning(len(padded))))
                        n_use = min(len(mag), 64)
                        bins = np.interp(np.linspace(0, max(1, n_use - 1), 42), np.arange(n_use), mag[:n_use])
                        max_b = max(1e-5, float(np.max(bins)))
                        scale = min(255.0, rms_norm * 255.0 * 1.35)
                        spectrum = [int(min(255, max(0, (b / max_b) * scale))) for b in bins]
                        on_level_callback(rms_norm, spectrum)

                    play_pcm_blocking(
                        data,
                        int(fs),
                        stop_event=self._stop_event,
                        on_chunk=_emit_chunk_levels if on_level_callback else None,
                    )
            finally:
                try:
                    os.remove(temp_wav)
                except Exception:
                    pass
        else:
            try:
                if os.path.exists(temp_wav):
                    os.remove(temp_wav)
            except Exception:
                pass
            raise Exception("Piper execution failed")

    def _speak_chatterbox(self, text: str, settings):
        """Execute Chatterbox TTS (High Quality Local)."""
        if not self.chatterbox:
            raise Exception("Chatterbox not loaded")
        
        try:
            self.logger.info("Generating with Chatterbox...")
            # Determine device (simple check)
            # Default generation
            wav_tensor = self.chatterbox.generate(text)
            
            # Convert to numpy
            wav_numpy = wav_tensor.squeeze().cpu().numpy()
            sr = self.chatterbox.sr
            
            # Playback
            if sd:
                from agent.voice.sound_cue import play_pcm_blocking
                play_pcm_blocking(wav_numpy, int(sr), stop_event=self._stop_event)
            else:
                # Fallback to file playback if sounddevice not avail
                fp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
                fp.close()
                import soundfile as sf
                sf.write(fp.name, wav_numpy, sr)
                self._play_mp3_windows(fp.name) # Renamed to _play_media_windows ideally, but works for wav
                try: os.remove(fp.name)
                except: pass
                
        except Exception as e:
            self.logger.error(f"Chatterbox generation failed: {e}")
            raise e

    def _speak_system(self, text: str, settings):
        """Fallback to robotic system voice."""
        self.logger.warning("Fallback: using pyttsx3")
        try:
             import multiprocessing
             rate = 200
             if settings:
                 rate = int(200 * settings.speed_modifier)
             
             p = multiprocessing.Process(target=_run_pyttsx3, args=(text, rate))
             p.start()
             while p.is_alive():
                 if self._stop_event.is_set():
                     try:
                         p.terminate()
                     except Exception:
                         pass
                     break
                 p.join(timeout=0.05)
        except:
            pass

def _run_pyttsx3(text, rate):
    try:
        import pyttsx3
        e = pyttsx3.init()
        e.setProperty('rate', rate)
        e.say(text)
        e.runAndWait()
    except:
        pass
