package com.relayq.domain;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Validates multi-step workflow definitions using Kahn's algorithm to guarantee
 * every workflow is a valid Directed Acyclic Graph (DAG) before inserting rows.
 */
public final class DagValidator {

    public record StepDefinition(String key, List<String> dependsOn) {}

    private DagValidator() {}

    public static List<String> validateAndSort(List<StepDefinition> steps) {
        if (steps == null || steps.isEmpty()) {
            throw new IllegalArgumentException("Workflow must contain at least one step");
        }

        Set<String> keys = new HashSet<>();
        for (StepDefinition step : steps) {
            if (step.key() == null || step.key().isBlank()) {
                throw new IllegalArgumentException("Workflow step key must not be blank");
            }
            if (!keys.add(step.key())) {
                throw new IllegalArgumentException("Duplicate workflow step key: " + step.key());
            }
        }

        Map<String, Integer> inDegree = new HashMap<>();
        Map<String, List<String>> adjacency = new HashMap<>();
        for (String key : keys) {
            inDegree.put(key, 0);
            adjacency.put(key, new ArrayList<>());
        }

        for (StepDefinition step : steps) {
            List<String> deps = step.dependsOn() == null ? List.of() : step.dependsOn();
            Set<String> seen = new HashSet<>();
            for (String dep : deps) {
                if (!keys.contains(dep)) {
                    throw new IllegalArgumentException("Step '" + step.key() + "' depends on unknown step '" + dep + "'");
                }
                if (dep.equals(step.key())) {
                    throw new IllegalArgumentException("Step '" + step.key() + "' cannot depend on itself");
                }
                if (seen.add(dep)) {
                    adjacency.get(dep).add(step.key());
                    inDegree.put(step.key(), inDegree.get(step.key()) + 1);
                }
            }
        }

        Deque<String> queue = new ArrayDeque<>();
        for (Map.Entry<String, Integer> entry : inDegree.entrySet()) {
            if (entry.getValue() == 0) {
                queue.add(entry.getKey());
            }
        }

        List<String> order = new ArrayList<>(keys.size());
        while (!queue.isEmpty()) {
            String current = queue.removeFirst();
            order.add(current);
            for (String next : adjacency.get(current)) {
                int remaining = inDegree.get(next) - 1;
                inDegree.put(next, remaining);
                if (remaining == 0) {
                    queue.addLast(next);
                }
            }
        }

        if (order.size() != keys.size()) {
            throw new IllegalArgumentException("Workflow contains a dependency cycle");
        }
        return order;
    }
}
