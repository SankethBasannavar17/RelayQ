package com.relayq.domain;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class DagValidatorTest {

    @Test
    void sortsValidDiamondDag() {
        List<DagValidator.StepDefinition> steps = List.of(
                new DagValidator.StepDefinition("receipt", List.of("charge", "reserve")),
                new DagValidator.StepDefinition("charge", List.of("validate")),
                new DagValidator.StepDefinition("reserve", List.of("validate")),
                new DagValidator.StepDefinition("validate", List.of())
        );

        List<String> order = DagValidator.validateAndSort(steps);
        assertThat(order.indexOf("validate")).isLessThan(order.indexOf("charge"));
        assertThat(order.indexOf("validate")).isLessThan(order.indexOf("reserve"));
        assertThat(order.indexOf("charge")).isLessThan(order.indexOf("receipt"));
        assertThat(order.indexOf("reserve")).isLessThan(order.indexOf("receipt"));
    }

    @Test
    void rejectsCycleInWorkflowGraph() {
        List<DagValidator.StepDefinition> cyclic = List.of(
                new DagValidator.StepDefinition("a", List.of("b")),
                new DagValidator.StepDefinition("b", List.of("c")),
                new DagValidator.StepDefinition("c", List.of("a"))
        );

        assertThatThrownBy(() -> DagValidator.validateAndSort(cyclic))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("cycle");
    }

    @Test
    void rejectsUnknownDependency() {
        List<DagValidator.StepDefinition> steps = List.of(
                new DagValidator.StepDefinition("a", List.of("missing"))
        );

        assertThatThrownBy(() -> DagValidator.validateAndSort(steps))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("unknown step");
    }
}
