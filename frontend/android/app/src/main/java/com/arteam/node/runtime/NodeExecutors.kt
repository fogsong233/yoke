package com.arteam.node.runtime

import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

internal const val WORKER_IDLE_SECONDS = 30L

internal fun idleThreadPool(size: Int) = ThreadPoolExecutor(
    size, size, WORKER_IDLE_SECONDS, TimeUnit.SECONDS, LinkedBlockingQueue(),
).apply { allowCoreThreadTimeOut(true) }
