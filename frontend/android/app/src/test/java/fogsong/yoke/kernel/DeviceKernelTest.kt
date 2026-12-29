package fogsong.yoke.kernel

import fogsong.yoke.transfer.TransferRules
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class DeviceKernelTest {
    @Test fun nativeRulesMatchWireFixtures() {
        val vectors = JSONArray(File(requireNotNull(System.getProperty("yoke.kernel.vectors"))).readText())
        for (index in 0 until vectors.length()) {
            val vector = vectors.getJSONArray(index)
            val name = vector.getString(0)
            val args = vector.getJSONArray(1)
            val method = DeviceKernel::class.java.declaredMethods.single { it.name == name }
            val values = Array(args.length()) { args.getInt(it) }
            assertEquals(vector.toString(), vector.getInt(2), method.invoke(DeviceKernel, *values))
        }
    }

    @Test fun nativeTransitionsMatchWasmScenarios() {
        val scenarios = JSONObject(File(requireNotNull(System.getProperty("yoke.kernel.scenarios"))).readText())
        fun code(value: Any) = if (value is Number) value.toInt() else
            DeviceKernel::class.java.getField(value.toString()).getInt(null)
        for (name in scenarios.keys()) {
            val type = Class.forName("fogsong.yoke.kernel.$name")
            val machine = type.getDeclaredConstructor().newInstance()
            val step = type.declaredMethods.single { it.name == "step" }
            val events = scenarios.getJSONArray(name)
            for (index in 0 until events.length()) {
                val event = events.getJSONArray(index)
                val args = event.getJSONArray(1)
                val values = Array(4) { i ->
                    when (val v = args.opt(i)) {
                        null -> 0L
                        is Number -> v.toLong()
                        else -> code(v).toLong()
                    }
                }
                val result = step.invoke(machine, code(event.get(0)), *values)
                assertEquals("$name $event", code(event.get(2)), result)
                val fields = event.optJSONObject(3) ?: continue
                for (key in fields.keys()) {
                    val getter = type.getMethod("get" + key.replaceFirstChar { it.uppercase() })
                    assertEquals("$name $event $key", fields.getLong(key), getter.invoke(machine))
                }
            }
        }
    }

    @Test fun offsetsNeverWrapIntoAnAuthorizedWindow() {
        assertEquals(-1L, TransferRules.writeEnd(128L, 0L, 1L shl 32, 64))
        assertFalse(TransferRules.canResume(128L, 1L shl 32, DeviceKernel.maxWindow()))
    }
}
