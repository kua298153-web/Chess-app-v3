package com.example

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ExampleRobolectricTest {

  @Test
  fun `app name and bundled Stockfish 19 WASM assets exist`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val appName = context.getString(R.string.app_name)
    assertEquals("Ashlok Chess", appName)

    val rootAssets = context.assets.list("www")?.toList().orEmpty()
    assertTrue("Expected www/index.html in APK assets", rootAssets.contains("index.html"))
    assertTrue("Expected www/sw.js in APK assets", rootAssets.contains("sw.js"))

    val compiledAssets = context.assets.list("www/assets")?.toList().orEmpty()
    assertTrue(
      "Expected compiled Ashlok bot Web Worker chunk in www/assets",
      compiledAssets.any { it.startsWith("ashlokBotWorker") && it.endsWith(".js") },
    )

    val engineAssets = context.assets.list("www/engine")?.toList().orEmpty()
    assertTrue(
      "Expected stockfish-19-single.js in APK assets",
      engineAssets.contains("stockfish-19-single.js"),
    )
    assertTrue(
      "Expected stockfish-19-single.wasm in APK assets",
      engineAssets.contains("stockfish-19-single.wasm"),
    )

    context.assets.openFd("www/engine/stockfish-19-single.wasm").use { fd ->
      assertEquals(99_169_054L, fd.length)
    }

    context.assets.open("www/engine/stockfish-19-single.wasm").use { stream ->
      val magic = ByteArray(4)
      val read = stream.read(magic)
      assertEquals(4, read)
      assertEquals(0x00.toByte(), magic[0])
      assertEquals('a'.code.toByte(), magic[1])
      assertEquals('s'.code.toByte(), magic[2])
      assertEquals('m'.code.toByte(), magic[3])
    }
  }

  @Test
  fun `network security config resource exists and MainActivity launches safely`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val xmlResId = context.resources.getIdentifier("network_security_config", "xml", context.packageName)
    assertTrue("Expected network_security_config.xml resource", xmlResId != 0)

    val controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
    val activity = controller.get()
    assertNotNull(activity)
    shadowOf(Looper.getMainLooper()).idle()
    controller.pause().stop().destroy()
  }
}
